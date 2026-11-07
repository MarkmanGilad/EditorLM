"""Account-owned workspace defaults. Preferences never grant access or entitlement."""
import html
from urllib.parse import urlencode

from auth_provider import AuthFault

KEY = "editorlm_workspace_preferences"
AGENTS = {"codex": "Codex", "claude-code": "Claude Code", "github-copilot": "GitHub Copilot"}
LANGUAGES = ("Hebrew", "English", "Arabic", "French", "Spanish", "Russian", "German")


def validate_preferences(value, locale="en"):
    default_language = "Hebrew" if locale == "he" else "English"
    if value is None:
        return {"version": 1, "language": default_language, "agents": [], "medical": False}
    if (not isinstance(value, dict) or set(value) != {"version", "language", "agents", "medical"}
            or type(value["version"]) is not int or value["version"] != 1
            or value["language"] not in LANGUAGES or type(value["medical"]) is not bool
            or not isinstance(value["agents"], list) or len(value["agents"]) > len(AGENTS)
            or any(not isinstance(agent, str) or agent not in AGENTS for agent in value["agents"])
            or len(set(value["agents"])) != len(value["agents"])):
        raise AuthFault("workspace_preferences_invalid")
    return {**value, "agents": [agent for agent in AGENTS if agent in value["agents"]]}


def read_preferences(provider, context, *, default_locale=None):
    user = provider.verified_user(context.access_token)
    if user.get("id") != context.user_id:
        raise AuthFault("authentication_response_invalid")
    metadata = user.get("user_metadata", {})
    if not isinstance(metadata, dict):
        raise AuthFault("authentication_response_invalid")
    return validate_preferences(metadata.get(KEY), default_locale or getattr(context, "locale", "en"))


def workspace_link(configuration, preferences):
    # Coder's existing workspace-creation UI owns creation, names and access.
    # These bounded values contain no credentials, file paths or commands.
    parameters = {
        "param.editorlm_language": preferences["language"],
        "param.editorlm_agents": ",".join(preferences["agents"]),
        "param.editorlm_medical": str(preferences["medical"]).lower(),
    }
    return configuration.origin + "/templates/" + configuration.template + "/workspace?" + urlencode(parameters)


def preferences_form(preferences, csrf, locale):
    he = locale == "he"
    text = lambda en, hebrew: hebrew if he else en
    form = '<form method="post" action="/cloud/preferences">'
    form += '<input type="hidden" name="csrf" value="' + html.escape(csrf, quote=True) + '">'
    form += '<label for="workspace-language">' + text("Working language", "שפת העבודה") + '</label><select id="workspace-language" name="language">'
    for language in LANGUAGES:
        selected = ' selected' if language == preferences["language"] else ''
        form += f'<option{selected}>{language}</option>'
    form += '</select><fieldset><legend>' + text("Agents", "סוכנים") + '</legend>'
    for agent, label in AGENTS.items():
        checked = ' checked' if agent in preferences["agents"] else ''
        form += f'<label class="cloud-choice"><input type="checkbox" name="{agent}" value="on"{checked}><bdi>{label}</bdi></label>'
    form += '</fieldset><fieldset><legend>' + text("Optional capabilities", "יכולות נוספות") + '</legend>'
    checked = ' checked' if preferences["medical"] else ''
    form += '<label class="cloud-choice"><input type="checkbox" name="medical" value="on"' + checked + '>' + text("Disability regulations", "תקנות הנכות") + '</label></fieldset>'
    form += '<p>' + text("Your plan determines package access. Connect each agent with your own account inside the workspace.", "זמינות החבילה תלויה בתוכנית החשבון. ההתחברות לכל סוכן נעשית בחשבון שלך מתוך סביבת העבודה.") + '</p>'
    form += '<button>' + text("Save preferences", "שמירת ההעדפות") + '</button> <a href="/cloud">' + text("Cancel", "ביטול") + '</a></form>'
    return form
