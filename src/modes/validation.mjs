// Public release: the pre-flight checks for real runs are not distributed, since no live integration is.
const note = 'No live AI integration is distributed in this release: there is nothing to validate. Use --simulate.';

export const sonderAides = async () => ({});
export const preflight = () => ({controles: [], plan: [], bloquants: 1, pret: false, appels_nominaux_total: 0, note});
export const rendrePreflight = (r) => r.note;
