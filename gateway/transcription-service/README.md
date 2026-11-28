# EditorLM transcription service

The 2.7.14 candidate includes the workspace client and gateway. Sandbox provider expenditure, separate consent per provider, and encrypted retention of results for up to 72 hours were approved on 2026-11-29. The Azure adapter was exercised with synthetic speech. The user-facing service and credit settlement have not been deployed. See [verification](../../Docs/Project_Book/11_Current_State_Verification.md) and the [transcription plan](../../Docs/Implementation_Plans/Audio_Video_Transcription_Plan_HE.md).

## Contract

- `POST /v1/transcriptions/{job}/admission` with `X-Transcription-Provider: openai|azure` confirms consent and allowance before any audio is read.
- `PUT /v1/transcriptions/{job}` sends one mono 16 kHz FLAC piece. Required headers: `X-Content-SHA256`, `X-Recording-Id` and `X-Audio-Duration-Ms`. `X-Transcription-Language` is optional. The provider is called synchronously.
- `GET /v1/transcriptions/{job}` recovers a retained result without resending audio.
- `POST /v1/transcriptions/{job}/ack` captures the charge, then deletes the retained result.
- `GET /v1/status`.

Every provider result is reduced to `{phrases: [{text, startMs?, endMs?, speaker?}]}`. OpenAI `gpt-transcribe` returns text only. Azure fast transcription returns times and speakers.

An explicit language hint goes to OpenAI as the list field `languages[]`, which `gpt-transcribe` uses instead of the older single `language`. The documentation does not show how the list is encoded; the bracket form follows the documentation's other list fields and must be confirmed in the first approved live request. Azure receives the hint as `locales`.

## Durability and billing

- Results are encrypted with AES-GCM and kept for up to 72 hours until acknowledged. A background task deletes expired results every 15 minutes, even when no request arrives.
- The workspace confirms each saved result from its local journal. A confirmation that failed is retried on the next run, so a disconnect after saving never leaves the charge open.
- A lost answer, an expired retention or a stale submission is resubmitted under the same reservation, at EditorLM's cost.
- Charging is cumulative per recording, so splitting a recording never changes its price.
- The account credit contract now has provider-specific microcredit rates per 60,000 ms, shared balance holds and receipt-bound settlement in `gateway/supabase/credit-transcription.sql`. The server measures decoded duration with its local `/usr/bin/ffmpeg`. A live account consent and scoped billing adapter are still required. The desktop expects credit admission before uploading a recording.
- `token_policy.py` and `gateway/supabase/proposed/017_transcription_tokens.sql` describe the old token contract. Do not apply that SQL to a credit deployment.

## Tests

```bash
py -X utf8 -m unittest discover -s test -p transcription_gateway_test.py
```
