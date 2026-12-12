// Identité d'un processus : protège contre la réutilisation des PID après un redémarrage.
// Empreinte = heure de démarrage du processus + ligne de commande. Linux : /proc ; Windows : CIM (PowerShell).
// Règle de sécurité : toute incertitude (outil indisponible, sortie illisible, empreinte non enregistrée) → 'incertain',
// et le Runner ne tue ni n'adopte jamais sur une identité incertaine.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const brut = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return {etat: 'absent'};
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if($p){'OK';$p.CreationDate.ToUniversalTime().ToString('o');$p.CommandLine}else{'ABSENT'}`],
      {encoding: 'utf8', timeout: 15000, windowsHide: true});
    if (r.error || r.status !== 0) return {etat: 'incertain'};
    const l = r.stdout.split(/\r?\n/);
    if (l[0] === 'ABSENT') return {etat: 'absent'};
    if (l[0] !== 'OK' || !l[1]) return {etat: 'incertain'};
    return {etat: 'present', start: l[1], cmd: l.slice(2).join(' ').trim()};
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const apres = stat.slice(stat.lastIndexOf(')') + 2).split(' '); // champs 3.. ; starttime = champ 22
    const start = apres[19];
    if (!/^\d+$/.test(start ?? '')) return {etat: 'incertain'};
    let cmd = '';
    try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); } catch { return {etat: 'incertain'}; }
    return {etat: 'present', start, cmd};
  } catch (e) {
    return {etat: e.code === 'ENOENT' ? 'absent' : 'incertain'};
  }
};

// Empreinte à enregistrer au lancement ; null si elle n'a pas pu être relevée (la tâche sera alors « incertaine »).
export function identify(pid) {
  const r = brut(pid);
  return r.etat === 'present' ? {start: r.start, cmd: r.cmd.slice(0, 300)} : null;
}

// Le processus `pid` est-il bien celui qu'on a lancé pour la tâche `id` ?
// 'identique' | 'absent' | 'different' (PID réutilisé par un autre processus) | 'incertain'.
export function verify(pid, identite, id) {
  const r = brut(pid);
  if (r.etat === 'absent') return 'absent';
  if (r.etat !== 'present') return 'incertain';
  if (!identite?.start) return 'incertain'; // pas d'empreinte enregistrée : on ne peut rien affirmer
  if (r.start !== identite.start) return 'different';
  if (!r.cmd.includes(id)) return 'different';
  return 'identique';
}
