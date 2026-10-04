-- Issue reports and aggregate download-request counts for the account website.
-- Reports reuse the encrypted, expiring web-record table: extending its
-- discriminator does not rewrite or convert any existing record.
alter table editorlm_web.records drop constraint records_purpose_check;
alter table editorlm_web.records add constraint records_purpose_check check (purpose in (
  'email_signin','email_view','desktop_handoff','browser_flow','browser_candidate',
  'browser_session','mfa_setup','website_signin','website_trial','desktop_signin','desktop_candidate',
  'support_report'));
create index account_web_support_reports on editorlm_web.records(created_at desc) where purpose = 'support_report';

-- Requests to the public download link, aggregated per UTC day, platform and
-- installer version. No account, address, cookie, device or installer event.
create table editorlm_web.download_counts (
  day date not null,
  platform text not null check (platform in ('windows', 'macos')),
  version text not null check (version ~ '^[0-9A-Za-z._-]{1,40}$'),
  requests integer not null check (requests > 0),
  primary key (day, platform, version)
);
revoke all on editorlm_web.download_counts from public, anon, authenticated, service_role;
grant select, insert, update on editorlm_web.download_counts to editorlm_account_web;
