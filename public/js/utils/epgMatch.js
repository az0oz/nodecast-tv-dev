/**
 * EpgMatch - turn channel names and guide IDs into a comparable key, so
 * "UK: BBC One FHD", "BBC.One.HD.uk" and "bbc one" all match.
 * Same idea as Dispatcharr/Threadfin name matching. Shared by browser and tests.
 */
const EpgMatch = {
    NOISE: /\b(?:uhd|fhd|hd|sd|4k|8k|hevc|h\.?26[45]|hdr|backup|raw|vip|digital|mono|new|multi|\d{3,4}p|\d{3,4}|fps|50fps|60fps)\b/g,
    LANG_TAIL: /\s(?:ar|en|fr|de|es|it|tr)$/,

    normalize(value) {
        if (!value) return '';
        let s = String(value).toLowerCase().normalize('NFKC');
        if (!/\s/.test(s)) s = s.replace(/\.[a-z]{2,3}$/, '');          // guide ID suffix: "bbc.one.uk"
        s = s.replace(/[_.\-]+/g, ' ');                                  // "beIN_SPORTS1", "beIN-SPORTS-MAX"
        s = s.replace(/^(?:\s*[[(|]?\s*[a-z0-9 ]{2,12}\s*[\])|:]\s*)+/, ''); // "UK: ", "|AR| ", "NEWS: UK: "
        s = s.replace(/[[(][^\])]*[\])]/g, ' ');                       // "(HEVC)", "[1080]", "(EN)"
        s = s.replace(/[✦★●◉✪]/g, ' ');
        s = s.replace(EpgMatch.NOISE, ' ').replace(/\s+/g, ' ').trim();
        s = s.replace(EpgMatch.LANG_TAIL, '');
        s = s.replace(/(^|\D)0+(?=\d)/g, '$1');                          // "Sport 01" -> "Sport 1"
        s = s.replace(/sports/g, 'sport');
        return s.replace(/[^a-z0-9\u0600-\u06ff]+/g, '');
    },

    /**
     * Index guide channels for lookup. Exact ID first, then exact name, then normalized key.
     * @param {{id: string, name?: string}[]} epgChannels
     */
    buildIndex(epgChannels) {
        const byId = new Map();
        const byName = new Map();
        const byKey = new Map();
        for (const ch of epgChannels || []) {
            if (ch.id != null && !byId.has(ch.id)) byId.set(ch.id, ch);
            if (ch.name) {
                const lower = String(ch.name).toLowerCase();
                if (!byName.has(lower)) byName.set(lower, ch);
            }
            for (const key of [EpgMatch.normalize(ch.name), EpgMatch.normalize(ch.id)]) {
                if (key && key.length > 1 && !byKey.has(key)) byKey.set(key, ch);
            }
        }
        return { byId, byName, byKey };
    },

    find(index, tvgId, name) {
        if (!index) return null;
        return (tvgId && index.byId.get(tvgId))
            || (name && index.byName.get(String(name).toLowerCase()))
            || index.byKey.get(EpgMatch.normalize(name))
            || (tvgId && index.byKey.get(EpgMatch.normalize(tvgId)))
            || null;
    }
};

if (typeof module !== 'undefined') module.exports = EpgMatch;
if (typeof window !== 'undefined') window.EpgMatch = EpgMatch;
