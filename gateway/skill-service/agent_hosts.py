"""Host contract shared by request validation and service smoke checks."""
from typing import Literal, get_args

AgentHost = Literal["codex", "claude-code", "github-copilot"]
AGENT_HOSTS = get_args(AgentHost)
DEFAULT_AGENT_HOST: AgentHost = "codex"
