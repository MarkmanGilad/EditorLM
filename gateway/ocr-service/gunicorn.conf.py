# One host/process/journal; preserve the native per-job cross-process locks.
bind = "127.0.0.1:3913"
workers = 1
worker_class = "gthread"
threads = 4
worker_connections = 16
backlog = 16
timeout = 150
graceful_timeout = 150
keepalive = 2
limit_request_line = 512
limit_request_fields = 32
limit_request_field_size = 20000
accesslog = None
errorlog = "-"
capture_output = False
