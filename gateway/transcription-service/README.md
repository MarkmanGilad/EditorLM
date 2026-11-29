# EditorLM transcription service

The 2.7.14 candidate includes the workspace client and gateway. On 2026-11-29 the owner approved production pricing of one credit per cumulative audio minute for each provider, separate consent and encrypted retention until acknowledgement for up to 72 hours. Both providers returned Hebrew text for a 12-second public recording. See the [deployment receipts](../../Docs/Project_Book/11_Current_State_Verification.md) and the [transcription plan](../../Docs/Implementation_Plans/Audio_Video_Transcription_Plan_HE.md).

## Contract

- `POST /v1/transcriptions/{job}/admission` with `X-Transcription-Provider: openai|azure` confirms the provider, plan, current price and consent before an upload. The worker reserves the measured amount before contacting the provider.
- `PUT /v1/transcriptions/{job}` sends one mono 16 kHz FLAC piece. Required headers: `X-Content-SHA256`, `X-Recording-Id` and `X-Audio-Duration-Ms`. `X-Transcription-Language` is optional. The provider is called synchronously.
- `GET /v1/transcriptions/{job}` recovers a retained result without resending audio.
- `POST /v1/transcriptions/{job}/ack` captures the charge, then deletes the retained result.
- `GET /v1/status`.

Every provider result is reduced to `{phrases: [{text, startMs?, endMs?, speaker?}]}`. OpenAI `gpt-transcribe` returns text only. Azure fast transcription returns times and speakers.

The approved live OpenAI test used multipart `languages[]` with the Hebrew code `he`. Azure receives the hint as `locales`.

## Durability and billing

- Results are encrypted with AES-GCM and kept for up to 72 hours until acknowledged. A background task deletes expired results every 15 minutes, even when no request arrives.
- The workspace confirms each saved result from its local journal. A confirmation that failed is retried on the next run, so a disconnect after saving never leaves the charge open.
- A lost answer, an expired retention or a stale submission is resubmitted under the same reservation, at EditorLM's cost.
- Charging is cumulative per recording, so splitting a recording never changes its price.
- The shared credit contract reserves microcredits against a pinned provider price and settles against the saved result hash. The worker measures decoded duration with the verified FFmpeg binary in its config. Account holders approve each provider in `/account/transcription-consent`. The worker can execute the private billing entry point. Account holders can read their status and record their own consent.
- The Azure adapter uses the VM's Speech identity. The OpenAI relay verifies both a Supabase account JWT and an independent server credential before using the existing provider key.
- `token_policy.py` and `gateway/supabase/proposed/017_transcription_tokens.sql` describe the old token contract. Do not apply that SQL to a credit deployment.

## Tests

```bash
py -X utf8 -m unittest discover -s test -p transcription_gateway_test.py
```
