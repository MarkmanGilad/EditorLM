"""Measure decoded audio on the gateway before reserving credits or dispatching."""
import re
import subprocess
from service import Fault, MAX_DURATION_MS

DEMUXERS = {"audio/flac": "flac", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3"}


def measured_duration(data, media, provider, *, decoder="/usr/bin/ffmpeg"):
    demuxer = DEMUXERS.get(media)
    if not demuxer:
        raise Fault("transcription_audio_rejected", 415)
    maximum = MAX_DURATION_MS[provider]
    # Generate timestamps from decoded samples. Bound the decoded timeline as well
    # as wall time, discard all PCM, and never follow input references to other files.
    args = [decoder, "-v", "error", "-xerror", "-nostdin",
            "-progress", "pipe:1", "-protocol_whitelist", "pipe", "-threads", "1",
            "-f", demuxer, "-i", "pipe:0", "-map", "0:a:0", "-af", "asetpts=N/SR/TB",
            "-t", str(maximum // 1000 + 1), "-ac", "1", "-ar", "16000",
            "-c:a", "pcm_s16le", "-f", "null", "-"]
    try:
        run = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=90, check=False)
    except OSError:
        raise Fault("transcription_unavailable", 503) from None
    except subprocess.TimeoutExpired:
        raise Fault("transcription_audio_rejected", 422) from None
    times = re.findall(rb"(?m)^out_time_us=([0-9]+)\r?$", run.stdout)
    if run.returncode or not times or b"progress=end" not in run.stdout:
        raise Fault("transcription_audio_rejected", 422)
    duration_ms = (int(times[-1]) + 999) // 1000
    if not 0 < duration_ms <= maximum:
        raise Fault("transcription_audio_rejected", 422)
    return duration_ms
