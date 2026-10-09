/** Exact aliases only: a catalog ID is not necessarily the installed plugin ID. */
const ALIASES: Readonly<Record<string, string>> = {
  '1password':'1password', anthropic:'anthropic', claudemigration:'anthropic',
  openai:'openai', codex:'openai', azurespeech:'microsoft', microsoft:'microsoft', alibaba:'alibaba',
  whatsapp:'whatsapp', matrix:'matrix', deepseek:'deepseek', deepseekprovider:'deepseek',
  openclawdeepseekprovider:'deepseek', discord:'discord', brave:'brave', openclaw:'openclaw',
  googlemeet:'google-meet', googlemeetings:'google-meet',
  zoom:'zoom', zoommeetings:'zoom', microsoftteams:'microsoft-teams', microsoftteamsmeetings:'microsoft-teams',
};
export function productLogo(values: string | readonly string[]): string | null {
  for (const value of typeof values === 'string' ? [values] : values) {
    const key = value.toLowerCase().replace(/^@openclaw\//, '').replace(/[^a-z0-9]/g, '');
    const asset = ALIASES[key];
    if (asset) return `/logos/products/${asset}.svg`;
  }
  return null;
}
