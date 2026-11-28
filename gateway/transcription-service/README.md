# EditorLM transcription service

Status: implemented on branch `claude/audio-transcription`, not deployed. No provider calls, price or consent are approved. See the [plan](../../Docs/Implementation_Plans/Audio_Video_Transcription_Plan_HE.md).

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
- Proposed rates are in `token_policy.py`. The SQL draft is in `gateway/supabase/proposed/017_transcription_tokens.sql`; it is not approved and is outside the baseline.

## Tests

```bash
py -X utf8 -m unittest discover -s test -p transcription_gateway_test.py
```
