import { HTML_TWEAKS_METHOD } from "../htmlTweaks.ts";

function declaringRule(rules, name) {
  for (const rule of rules) {
    if (rule.style?.getPropertyValue(name)) return rule;
    const nested = rule.cssRules && declaringRule(rule.cssRules, name);
    if (nested) return nested;
  }
}

const host = window.parent;
if (host !== window) {
  window.addEventListener("message", ({ source, data }) => {
    if (source !== host || data?.jsonrpc !== "2.0" || data.method !== HTML_TWEAKS_METHOD) return;
    const sheets = [...document.querySelectorAll("style")].flatMap(({ sheet }) => sheet ?? []);
    for (const [name, value] of Object.entries(data.params?.values ?? {})) {
      // Set where the page declares it: an inline style on the root would also beat the page's
      // own overrides, such as a dark theme, and show something the saved file does not.
      declaringRule(
        sheets.flatMap(({ cssRules }) => [...cssRules]),
        name,
      )?.style.setProperty(name, value);
    }
  });
}
