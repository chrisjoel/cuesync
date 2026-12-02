export type StreamProvider = 'facebook' | 'youtube' | 'tiktok';

/**
 * Les lives ouvrent Facebook, YouTube ou TikTok. Le nom d'hôte est vérifié après
 * lecture de l'URL, pour écarter les sosies et les liens javascript:.
 */
export function streamProvider(raw: string): StreamProvider | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    host === 'facebook.com' ||
    host.endsWith('.facebook.com') ||
    host === 'fb.watch' ||
    host.endsWith('.fb.watch')
  )
    return 'facebook';
  if (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be' ||
    host.endsWith('.youtu.be')
  )
    return 'youtube';
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'tiktok';
  return null;
}
