// Arweave gateways now redirect a plain tx link to a per-file subdomain
// (irys.xyz -> arweave.net -> <hash>.arweave.net). Vercel's image optimizer
// refuses that subdomain and answers 404, so every sleeve broke.
// /raw/<id> on arweave.net serves the bytes directly, with no redirect.
const TX = /^https:\/\/(?:arweave\.net|gateway\.irys\.xyz)\/([A-Za-z0-9_-]{43})$/;

export function artUrl(src: string): string {
  const id = TX.exec(src)?.[1];
  return id ? `https://arweave.net/raw/${id}` : src;
}
