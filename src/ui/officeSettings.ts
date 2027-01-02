import { direction, isLocale } from "./interfaceLocale.js";
import { officeText } from "./officeMessages.js";
import { setupText } from "./setupMessages.js";

/** Keep the native settings editor in charge. The two setting values are literal identifiers. */
export function officeSettingsHtml(language: string): string {
  const locale = isLocale(language) ? language : "en";
  const code = (value: string) => `<code dir="ltr">${value}</code>`;
  const choices = officeText(locale, "settingsChoices", {
    work: code("work/"), formats: code(".docx, .xlsx, .pptx"), viewer: code("viewer"), office: code("office"),
  });
  return `<section class="choice" id="office-settings" lang="${locale}" dir="${direction(locale)}">
    <h2><bdi>Office</bdi></h2>
    <p class="hint">${setupText(locale, "officeOpen")} ${choices}</p>
    <button type="button" class="secondary" id="office-settings-button">${setupText(locale, "officeSettings")}</button>
  </section>`;
}
