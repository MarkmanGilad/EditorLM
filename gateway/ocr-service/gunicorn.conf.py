# One process and journal, bounded request concurrency. No access/body/token logs.
bind = "127.0.0.1:3912"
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
