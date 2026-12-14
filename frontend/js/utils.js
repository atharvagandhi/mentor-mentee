// Shared Utility Functions
// escapeHtml and other cross-cutting helpers used throughout the frontend.
export function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    }[char]));
}

// Render untrusted plain text or Markdown in a small, safe subset suitable for
// meeting notes. Decode legacy HTML entities before escaping to avoid displaying
// values such as `&amp;` literally when older records were encoded twice.
export function formatMeetingText(value) {
    let text = String(value ?? '');
    for (let i = 0; i < 2 && /&(?:amp|lt|gt|quot|#0?39);/i.test(text); i++) {
        const decoder = document.createElement('textarea');
        decoder.innerHTML = text;
        text = decoder.value;
    }
    return escapeHtml(text)
        .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
        .replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>')
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/^\s{0,3}#{1,6}\s+(.+)$/gm, '<strong>$1</strong>')
        .replace(/\n/g, '<br>');
}

export function departmentScope(user) {
  if (user?.departmentId) return `id:${user.departmentId}`;
  const department = String(user?.department || '');
  return department ? `legacy:${department}|${String(user?.schoolId || '')}` : '';
}

export function exportToCSV(filename, rows) {
    const processRow = function (row) {
        let finalVal = '';
        for (let j = 0; j < row.length; j++) {
            let innerValue = row[j] === null || row[j] === undefined ? '' : row[j].toString();
            if (row[j] instanceof Date) {
                innerValue = row[j].toLocaleString();
            }
            let result = innerValue.replace(/"/g, '""');
            if (result.search(/("|,|\n)/g) >= 0)
                result = '"' + result + '"';
            if (j > 0)
                finalVal += ',';
            finalVal += result;
        }
        return finalVal + '\n';
    };

    let csvFile = '';
    for (let i = 0; i < rows.length; i++) {
        csvFile += processRow(rows[i]);
    }

    const blob = new Blob([csvFile], { type: 'text/csv;charset=utf-8;' });
    if (navigator.msSaveBlob) { // IE 10+
        navigator.msSaveBlob(blob, filename);
    } else {
        const link = document.createElement("a");
        if (link.download !== undefined) {
            const url = URL.createObjectURL(blob);
            link.setAttribute("href", url);
            link.setAttribute("download", filename);
            link.style.visibility = 'hidden';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        }
    }
}

