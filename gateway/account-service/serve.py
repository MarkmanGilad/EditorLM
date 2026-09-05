"""Native hosted entry point: no shell interpolation or request-URL logging."""
import os
import re

import uvicorn


def server_options(environment):
    port = environment.get("PORT", "10000")
    if (not isinstance(port, str) or not re.fullmatch(r"[1-9][0-9]{0,4}", port)
            or int(port) > 65535):
        raise RuntimeError("account_service_port_invalid")
    return {
        "host": "0.0.0.0", "port": int(port), "access_log": False,
        # URLs/secure cookies use the configured canonical origin, never a
        # caller-controlled forwarded header. TLS terminates at the host edge.
        "proxy_headers": False, "server_header": False,
    }


def main():
    uvicorn.run("main:app", **server_options(os.environ))


if __name__ == "__main__":
    main()
