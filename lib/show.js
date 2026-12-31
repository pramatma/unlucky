/** A short, one-line way to print any value. */
export function show(value) {
    let text;
    if (typeof value === 'string')
        text = JSON.stringify(value);
    else if (value instanceof Error)
        text = `${value.name}: ${value.message}`;
    else if (typeof value === 'function')
        text = `${value.name || 'function'}()`;
    else if (typeof value === 'object' && value !== null) {
        try {
            text = JSON.stringify(value) ?? String(value);
        }
        catch {
            text = Object.prototype.toString.call(value);
        }
    }
    else
        text = String(value);
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}
