import base64,hashlib,json,time,unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit
import test_cloud_release as fixtures
from cloud_release_download import DirectSession,DownloadPacer,download_release,ORIGIN
from cloud_release_contract import ReleaseError

class DownloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):fixtures.SignedReleaseTests.setUpClass()
    def setUp(self):
        self.f=fixtures.SignedReleaseTests();self.f.setUp();self.objects={}
        def entry(name,raw):
            sha=hashlib.sha256(raw).hexdigest();blob=name+'/'+sha+('.json' if name!='artifacts' else '')
            self.objects['/releases/'+blob]=raw
            return {'url':'https://'+ORIGIN+'/releases/'+blob+'?sp=r&spr=https&sr=b&sig=fixture','sha256':sha}
        raw=self.f.sign(self.f.manifest)
        self.delivery={'schemaVersion':1,'releaseId':'local-test-1','generation':1,'expiresAt':time.time()+300,
            'manifestSha256':hashlib.sha256(base64.b64decode(json.loads(raw)['payload'])).hexdigest(),
            'manifest':entry('manifests',raw),'keyring':entry('keyrings',self.f.keyring),'artifacts':{}}
        for c in self.f.manifest['components']:
            b=(self.f.base/(c['id']+'.archive')).read_bytes();self.delivery['artifacts'][c['id']]={**entry('artifacts',b),'bytes':len(b)}
        self.session=Mock();self.session.get.side_effect=self.response
        self.config={'trustAnchor':self.f.anchor['public'],'node':fixtures.NODE,'base':fixtures.BASE,'channel':'sandbox'}
    def tearDown(self):self.f.tearDown()
    def response(self,url,**kwargs):
        self.assertFalse(kwargs['allow_redirects']);r=Mock();r.status_code=200;r.headers={}
        r.iter_content.return_value=[self.objects[urlsplit(url).path]]
        ctx=Mock();ctx.__enter__=Mock(return_value=r);ctx.__exit__=Mock(return_value=False);return ctx
    def download(self, **options):
        return download_release(self.delivery,self.config,self.f.root/'release-cache',generation=1,
                                software_root=self.f.root,session=self.session,**options)

    def test_full_disk_stops_before_metadata_and_wrong_cache_scope_is_rejected(self):
        with self.assertRaisesRegex(ReleaseError,'disk_space_insufficient'):
            self.download(free_space=lambda root:Mock(free=0))
        self.session.get.assert_not_called()
        with self.assertRaisesRegex(ReleaseError,'release_cache_scope_invalid'):
            download_release(self.delivery,self.config,self.f.home/'downloads',generation=1,
                             software_root=self.f.root,session=self.session)
        self.session.get.assert_not_called()
        self.assertFalse((self.f.home/'downloads').exists())

    def test_artifact_space_reserved_before_download_and_rechecked_between_files(self):
        ample=Mock(free=10**12);empty=Mock(free=0)
        with self.assertRaisesRegex(ReleaseError,'disk_space_insufficient'):
            self.download(free_space=Mock(side_effect=[ample,empty]))
        self.assertEqual(self.session.get.call_count,2)
        self.session.reset_mock()
        with self.assertRaisesRegex(ReleaseError,'disk_space_insufficient'):
            self.download(free_space=Mock(side_effect=[ample,ample,ample,empty]))
        self.assertEqual(self.session.get.call_count,3)
        self.assertEqual(len(list((self.f.root/'release-cache').glob('*.artifact'))),1)
        self.assertFalse(list((self.f.root/'release-cache').glob('*.part')))

    def test_signed_manifest_above_old_two_megabyte_limit_downloads(self):
        self.f.manifest['components'][0]['files'] += [
            {'path':'dependency/file-'+str(i), 'sha256':'a'*64, 'bytes':1, 'mode':0o644} for i in range(20000)]
        raw=self.f.sign(self.f.manifest);sha=hashlib.sha256(raw).hexdigest()
        self.assertGreater(len(raw),2*1024*1024)
        path='/releases/manifests/'+sha+'.json';self.objects[path]=raw
        self.delivery['manifest']={'url':'https://'+ORIGIN+path+'?sp=r&spr=https&sr=b&sig=fixture','sha256':sha}
        self.delivery['manifestSha256']=hashlib.sha256(base64.b64decode(json.loads(raw)['payload'])).hexdigest()
        self.assertEqual(self.download()[0],raw)
    def test_verified_artifacts_and_cache_are_checked_again(self):
        _,_,paths,trust=self.download();self.assertEqual(trust['highestSequence'],1)
        self.assertEqual(len(paths),2)
        path=paths['office-viewer'];path.write_bytes(b'tampered')
        self.session.reset_mock();self.download();self.assertNotEqual(path.read_bytes(),b'tampered')
        self.assertEqual(self.session.get.call_count,3)
    def test_other_origin_write_capability_and_other_blob_are_rejected(self):
        original=self.delivery['manifest']['url']
        for value in [original.replace(ORIGIN,'example.com'),original.replace('sp=r','sp=rw'),original.replace('/manifests/','/artifacts/')]:
            self.delivery['manifest']['url']=value
            with self.assertRaises(ReleaseError):self.download()
        self.session.get.assert_not_called()
    def test_tampered_signed_metadata_stops_before_artifact_download(self):
        key=urlsplit(self.delivery['manifest']['url']).path;self.objects[key]+=b' '
        with self.assertRaisesRegex(ReleaseError,'release_download_hash_mismatch'):self.download()
        self.assertEqual(self.session.get.call_count,1)
        self.assertFalse(list((self.f.root/'release-cache').glob('*.part')))
    def test_expiry_generation_and_artifact_assignment_mismatch(self):
        self.delivery['generation']=2
        with self.assertRaises(ReleaseError):self.download()
        self.session.get.assert_not_called();self.delivery['generation']=1
        self.delivery['artifacts']['office-viewer']['bytes']+=1
        with self.assertRaisesRegex(ReleaseError,'release_artifacts_invalid'):self.download()
        self.assertEqual(self.session.get.call_count,2)
    def test_stream_overrun_cannot_replace_a_valid_cache_file(self):
        _,_,paths,_=self.download();p=paths['office-viewer'];p.write_bytes(b'old-invalid-cache')
        name=urlsplit(self.delivery['artifacts']['office-viewer']['url']).path;self.objects[name]+=b'extra'
        with self.assertRaisesRegex(ReleaseError,'release_download_oversize'):self.download()
        self.assertEqual(p.read_bytes(),b'old-invalid-cache')
        self.assertFalse(list(p.parent.glob('*.part')))

    def test_expired_grants_renew_only_the_same_objects_between_artifacts(self):
        from copy import deepcopy
        now=[time.time()];self.delivery['expiresAt']=now[0]+300
        original=self.response
        seen=[]
        def response(url,**options):
            seen.append(url)
            if '/artifacts/' in url:
                if now[0]>=self.delivery['expiresAt']:self.assertIn('sig=renewed',url)
                now[0]+=310  # A slow completed artifact outlives the other URLs.
            return original(url,**options)
        self.session.get.side_effect=response
        def refresh():
            fresh=deepcopy(self.delivery);fresh['expiresAt']=now[0]+300
            for entry in [fresh['manifest'],fresh['keyring'],*fresh['artifacts'].values()]:
                entry['url']=entry['url'].replace('sig=fixture','sig=renewed')
            return fresh
        renew=Mock(side_effect=refresh)
        _,_,paths,_=self.download(clock=lambda:now[0],renew=renew)
        self.assertEqual(len(paths),2);renew.assert_called_once()
        self.assertIn('sig=renewed',seen[-1])
        for component in self.f.manifest['components']:
            self.assertEqual(hashlib.sha256(paths[component['id']].read_bytes()).hexdigest(),component['artifact']['sha256'])

    def test_renewal_cannot_change_release_metadata_artifacts_or_scope(self):
        from copy import deepcopy
        now=time.time();self.delivery['expiresAt']=now+1
        variants=[]
        for key,value in (('releaseId','other'),('generation',2),('manifestSha256','a'*64),('expiresAt',now-1)):
            fresh=deepcopy(self.delivery);fresh[key]=value;variants.append(fresh)
        fresh=deepcopy(self.delivery);fresh['manifest']['sha256']='a'*64;variants.append(fresh)
        fresh=deepcopy(self.delivery);fresh['artifacts']['office-viewer']['bytes']+=1;variants.append(fresh)
        fresh=deepcopy(self.delivery);fresh['artifacts']['office-viewer']['url']=fresh['artifacts']['office-viewer']['url'].replace('sp=r','sp=rw');variants.append(fresh)
        for fresh in variants:
            with self.subTest(value=fresh),self.assertRaises(ReleaseError):
                self.download(clock=lambda:now,renew=lambda:fresh)
        self.session.get.assert_not_called()

    def test_expiry_without_renewal_preserves_completed_cache_and_stops(self):
        now=[time.time()];self.delivery['expiresAt']=now[0]+300
        original=self.response
        def response(url,**options):
            result=original(url,**options)
            if '/artifacts/' in url:now[0]+=310
            return result
        self.session.get.side_effect=response
        with self.assertRaisesRegex(ReleaseError,'release_delivery_expired'):
            self.download(clock=lambda:now[0])
        self.assertEqual(self.session.get.call_count,3)
        self.assertEqual(len(list((self.f.root/'release-cache').glob('*.artifact'))),1)
        self.assertFalse(list((self.f.root/'release-cache').glob('*.part')))

    def test_interrupted_pacing_cleans_partial_without_replacing_cached_bytes(self):
        _,_,paths,_=self.download();path=paths['office-viewer'];path.write_bytes(b'preserve until replacement verified')
        calls=[]
        def interrupted(size):
            calls.append(size)
            if len(calls)==3:raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):self.download(pace=interrupted)
        self.assertEqual(path.read_bytes(),b'preserve until replacement verified')
        self.assertFalse(list((self.f.root/'release-cache').glob('*.part')))

    def test_default_transport_has_no_proxy_redirect_or_optional_package_dependency(self):
        response=Mock(status=302);response.getheader.return_value='identity'
        response.read.side_effect=[b'first',b'last',b'']
        connection=Mock();connection.getresponse.return_value=response
        with patch('cloud_release_download.http.client.HTTPSConnection',return_value=connection) as create:
            with DirectSession().get('https://'+ORIGIN+'/releases/x?sig=fixture',
                    timeout=(5,60),allow_redirects=False,stream=True) as stream:
                self.assertEqual(stream.status_code,302)
                self.assertEqual(list(stream.iter_content(100)),[b'first',b'last'])
            create.assert_called_once_with(ORIGIN,timeout=5)
            connection.request.assert_called_once_with('GET','/releases/x?sig=fixture',headers={'Accept-Encoding':'identity'})
            connection.sock.settimeout.assert_called_once_with(60)
            connection.close.assert_called_once()

    def test_default_transport_closes_failed_handshake_without_following_another_origin(self):
        connection=Mock();connection.request.side_effect=OSError('synthetic offline')
        with patch('cloud_release_download.http.client.HTTPSConnection',return_value=connection):
            with self.assertRaises(OSError):
                DirectSession().get('https://'+ORIGIN+'/releases/x',timeout=(5,60),allow_redirects=False,stream=True)
            connection.close.assert_called_once()
            with self.assertRaises(ReleaseError):
                DirectSession().get('https://example.com/releases/x',timeout=(5,60),allow_redirects=False,stream=True)

class PacerTests(unittest.TestCase):
    def test_read_budget_includes_short_sleeps_and_idle_time_cannot_create_a_burst(self):
        now=[0.0];sleeps=[]
        def sleep(seconds):
            sleeps.append(seconds);now[0]+=max(seconds/2,0.00001)
        pace=DownloadPacer(65536,clock=lambda:now[0],sleep=sleep)
        pace(65536);self.assertGreaterEqual(now[0],1.0)
        now[0]+=100;before=now[0]
        pace(32768);self.assertGreaterEqual(now[0]-before,0.5)
        self.assertGreater(len(sleeps),2)
        before=now[0];pace(0);self.assertEqual(now[0],before)

    def test_invalid_rate_and_backward_clock_are_refused(self):
        for value in (True,0,-1,1.5):
            with self.assertRaises(ReleaseError):DownloadPacer(value)
        pace=DownloadPacer(clock=Mock(side_effect=[10,9]))
        with self.assertRaisesRegex(ReleaseError,'release_clock_invalid'):pace(1)

if __name__=='__main__':unittest.main()
