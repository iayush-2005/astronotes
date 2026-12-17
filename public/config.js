/* AstroNotes settings. Everything here is public on purpose: never put a password or API key in it.
 * googleClientId: turns on Google Drive sync (see the runbook, section 7). A Client ID is public by design.
 * nasaApi: the address of your AstroNotes Worker, e.g. 'https://astronotes-api.yourname.workers.dev'
 *          (see the README, "NASA data"). Empty = NASA's shared demo key, limited to 30 requests an hour. */
window.ASTRONOTES_CONFIG = window.ASTRONOTES_CONFIG || {
  googleClientId: "",
  nasaApi: "https://astronotes-api.jasuto-a-firosofa.workers.dev",
};
