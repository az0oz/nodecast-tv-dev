/** Escape text for safe use inside HTML markup and attributes. */
export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Quote a value for use inside [attr="..."] in a CSS selector. */
export const cssString = (value) => String(value ?? '').replace(/["\\]/g, '\\$&');
