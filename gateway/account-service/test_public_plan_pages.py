"""In-memory tests for the public pages. No account application or network needed."""
from html.parser import HTMLParser
import json
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from landing_routes import register_landing_routes


class Page(HTMLParser):
    def __init__(self, content):
        super().__init__()
        self.links, self.top, self.ids, self.text = [], {}, set(), []
        self.in_topnav = False
        self.feed(content)

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if 'id' in attr:
            self.ids.add(attr['id'])
        if tag == 'nav':
            self.in_topnav = attr.get('class') == 'topnav'
        if tag == 'a':
            self.links.append(attr['href'])
            if self.in_topnav:
                self.top[attr['href']] = attr

    def handle_endtag(self, tag):
        if tag == 'nav':
            self.in_topnav = False

    def handle_data(self, data):
        self.text.append(data)

    def copy(self):
        return ' '.join(''.join(self.text).split())


class PublicPlanPagesTests(unittest.TestCase):
    pages = {'/pricing': 'plan_pricing', '/terms': 'plan_terms', '/privacy': 'plan_privacy'}

    def setUp(self):
        app = FastAPI()
        register_landing_routes(app, 'https://app.editorlm.com', None)
        self.client = TestClient(app, base_url='https://editorlm.com', follow_redirects=False)
        self.addCleanup(self.client.close)

    def get_page(self, path):
        response = self.client.get(path)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn('set-cookie', response.headers)
        self.assertIn('<html lang="en" dir="ltr">', response.text)
        self.assertNotIn('{{logo}}', response.text)
        return Page(response.text)

    def test_home_navigation_in_all_five_languages_preserves_account_and_trial_links(self):
        home = self.get_page('/')
        script = self.client.get('/assets/landing-language.js').text
        messages, _ = json.JSONDecoder().raw_decode(script.split('const messages = ', 1)[1])
        for path, key in self.pages.items():
            self.assertEqual(home.top[path]['data-ui'], key)
            self.assertEqual(home.top[path]['hreflang'], 'en')
            self.assertEqual(home.links.count(path), 2)
        refund_link = '/terms#cancellation-and-refunds'
        self.assertEqual(home.links.count(refund_link), 2)
        self.assertLess(home.links.index(refund_link), home.links.index('https://account.editorlm.com/register'))
        self.assertEqual(self.client.get('/').text.count('data-ui="plan_refunds" href="' + refund_link + '" hreflang="en"'), 2)
        for column, (language, indicator) in enumerate((('en', ''), ('fr', 'anglais'), ('es', 'inglés'),
                                                        ('ar', 'بالإنجليزية'), ('he', 'באנגלית'))):
            with self.subTest(language=language):
                for key in (*self.pages.values(), 'plan_refunds'):
                    self.assertEqual(len(messages[key]), 5)
                    self.assertTrue(messages[key][column].strip())
                    self.assertIn(indicator, messages[key][column])
                self.assertIn('200', messages['trial_summary'][column])
        self.assertIn('code === "ar" || code === "he" ? "rtl" : "ltr"', script)
        for link in ('https://app.editorlm.com/sign-in?destination=account', 'https://app.editorlm.com/account',
                     'https://account.editorlm.com/register', 'https://account.editorlm.com/account',
                     'https://account.editorlm.com/download?platform=windows', 'https://account.editorlm.com/download?platform=macos'):
            self.assertIn(link, home.links)
        for kind in ('terms', 'privacy'):
            self.assertIn(f'https://account.editorlm.com/legal/desktop-trial-{kind}-2026-12-04-v1', home.links)

    def test_read_only_english_pages_and_same_contact(self):
        contacts = set()
        for path in self.pages:
            with self.subTest(path=path):
                page = self.get_page(path)
                self.assertEqual(page.top[path]['aria-current'], 'page')
                self.assertTrue(self.pages.keys() <= page.top.keys())
                self.assertIn('Paid subscriptions are not available.', page.copy())
                mail = [link for link in page.links if link.startswith('mailto:')]
                self.assertEqual(len(mail), 1)
                contacts.update(mail)
                source = self.client.get(path + '?account=untrusted-input').text
                for token in ('<script', '<form', '<button', '/account/purchases', 'untrusted-input',
                              'top-up', '$14', '[Confirm', '[Support', 'PROPOSED'):
                    self.assertNotIn(token, source)
                self.assertNotIn('extra credits', source.replace('Extra credits are not sold.', '').lower())
                self.assertEqual(self.client.post(path).status_code, 405)
                self.assertEqual(self.client.get(path + '/private').status_code, 404)
                redirect = self.client.get('https://app.editorlm.com' + path + '?account=discard')
                self.assertEqual(redirect.status_code, 308)
                self.assertEqual(redirect.headers['location'], 'https://editorlm.com' + path)
        self.assertEqual(len(contacts), 1)

    def test_monthly_price_and_trial_do_not_offer_an_automatic_upgrade(self):
        for path in ('/pricing', '/terms'):
            copy = self.get_page(path).copy()
            self.assertEqual(copy.count('$19 USD per month'), 1)
            for phrase in ('applicable tax', '1,200', 'monthly until canceled', 'Unused monthly credits expire',
                           'requires no payment and never converts automatically', 'unused trial credits expire',
                           'AI agent subscriptions are separate'):
                self.assertIn(phrase, copy)

    def test_refunds_are_distinct_from_cancellation_and_linked_from_pricing(self):
        terms = self.get_page('/terms')
        self.assertIn('/terms#cancellation-and-refunds', self.get_page('/pricing').links)
        self.assertIn('cancellation-and-refunds', terms.ids)
        self.assertIn('https://www.paddle.com/legal/refund-policy', terms.links)
        self.assertIn('https://paddle.net/', terms.links)
        for phrase in ('Canceling does not issue a refund', 'within 14 days of the transaction', 'at its discretion',
                       'A refund is not guaranteed.', 'mandatory consumer rights'):
            self.assertIn(phrase, terms.copy())

    def test_personal_credit_limits_and_potential_reseller(self):
        for path in ('/pricing', '/terms'):
            with self.subTest(path=path):
                copy = self.get_page(path).copy()
                for phrase in ('If this plan is offered, Paddle would act as the reseller for purchases made through Paddle',
                               'can be used only in EditorLM Desktop', 'cannot be transferred or redeemed for money',
                               'no cash value', 'does not affect your refund rights', 'Unused credits do not carry over',
                               'Extra credits are not sold', 'no overage charges or automatic purchases',
                               'pauses until renewal'):
                    self.assertIn(phrase, copy)

    def test_ocr_example_is_separate_from_other_processing_and_uses_no_cash_conversion(self):
        prices = self.get_page('/pricing')
        self.assertIn('/pricing#credit-example', self.get_page('/terms').links)
        self.assertIn('credit-example', prices.ids)
        self.assertIn('For example, processing 10 pages with Azure Read uses 3 credits for OCR.', prices.copy())
        self.assertIn('both the free trial and the monthly plan', prices.copy())
        self.assertIn('text embedding, search and transcription each draw separately from the same balance', prices.copy())
        self.assertEqual(prices.copy().count('$'), 1)

    def test_paid_retention_rights_and_support_are_separate_from_trial_retention(self):
        copy = self.get_page('/privacy').copy()
        for phrase in ('at least seven years after account closure', 'Later financial activity', 'may extend that period',
                       'Support emails and replies have no fixed deletion date', 'access to your information, corrections',
                       'deletion or account closure', 'identity verification', 'obligations to retain records'):
            self.assertIn(phrase, copy)
        self.assertNotIn('one year', copy)

    def test_privacy_distinguishes_processing_from_checkout(self):
        privacy = self.get_page('/privacy')
        self.assertIn('https://www.paddle.com/legal/privacy', privacy.links)
        self.assertIn('https://account.editorlm.com/legal/desktop-trial-privacy-2026-12-04-v1#en', privacy.links)
        for phrase in ('search index stay on your computer', 'OpenAI or Microsoft Azure', 'chosen AI agent',
                       'your email, account and service identifiers', 'does not send project files or agent credentials'):
            self.assertIn(phrase, privacy.copy())
