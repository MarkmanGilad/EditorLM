import unittest
from unittest.mock import patch

import serve


class HostedEntryTests(unittest.TestCase):
    def test_fixed_safe_options_and_platform_port(self):
        expected = {"host": "0.0.0.0", "port": 10000, "access_log": False,
                    "proxy_headers": False, "server_header": False}
        self.assertEqual(serve.server_options({}), expected)
        self.assertEqual(serve.server_options({"PORT": "8080"}), {**expected, "port": 8080})

    def test_invalid_port_does_not_echo_environment_values(self):
        for value in ("", "0", "-1", "65536", " 8080", "8080;secret", "1.5", None, 10000):
            with self.subTest(value=value), self.assertRaisesRegex(RuntimeError, "^account_service_port_invalid$"):
                serve.server_options({"PORT": value})

    def test_launches_production_factory_without_logging_keys_or_codes(self):
        with patch.dict(serve.os.environ, {"PORT": "8080", "UVICORN_ACCESS_LOG": "true",
                                          "FORWARDED_ALLOW_IPS": "*"}), patch.object(serve.uvicorn, "run") as run:
            serve.main()
            run.assert_called_once_with("main:app", host="0.0.0.0", port=8080,
                                        access_log=False, proxy_headers=False, server_header=False)


if __name__ == "__main__":
    unittest.main()
