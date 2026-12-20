/** Logo/poster URL that loads on this page: plain-http images go through the server proxy on https pages. */
export function proxiedImageUrl(url) {
    if (!url) return '/img/placeholder.png';
    if (window.location.protocol === 'https:' && url.startsWith('http://')) {
        return `/api/proxy/image?url=${encodeURIComponent(url)}`;
    }
    return url;
}
