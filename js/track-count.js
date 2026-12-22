const pluralRules = new Intl.PluralRules('ru');
const numberFormat = new Intl.NumberFormat('ru');
const trackForms = { one: 'трек', few: 'трека', many: 'треков' };

export function formatTrackCount(count) {
  const form = trackForms[pluralRules.select(count)] || trackForms.many;
  return numberFormat.format(count) + '\u00a0' + form;
}
