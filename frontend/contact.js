(() => {
    const form = document.getElementById('contact-form');
    const status = document.getElementById('contact-status');
    const button = form.querySelector('button');
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (button.disabled) return;
        const fields = Object.fromEntries(new FormData(form));
        if (fields._honey) return;
        for (const key of ['name', 'email', 'subject', 'message']) {
            fields[key] = fields[key].trim();
            if (!fields[key]) {
                status.textContent = 'Please complete all fields.';
                form.elements.namedItem(key).focus();
                return;
            }
        }
        const target = new URL(form.action);
        const recipient = decodeURIComponent(target.pathname.slice(1));
        target.pathname = '/ajax' + target.pathname;
        button.disabled = true;
        button.textContent = 'Sending…';
        status.textContent = 'Sending your message. Please keep this page open.';
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000);
        try {
            const response = await fetch(target.href, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(fields),
                signal: controller.signal
            });
            const result = await response.json();
            if (!response.ok || String(result.success) !== 'true') throw new Error('Unconfirmed');
            status.textContent = 'Thank you! Your message has been sent.';
            form.reset();
        } catch {
            const link = document.createElement('a');
            link.href = 'mailto:' + recipient + '?subject=' + encodeURIComponent(fields.subject)
                + '&body=' + encodeURIComponent(fields.message + '\n\n' + fields.name + '\n' + fields.email);
            link.textContent = recipient;
            status.replaceChildren('Delivery could not be confirmed. You can email me at ', link, '.');
        } finally {
            clearTimeout(timeout);
            button.disabled = false;
            button.textContent = 'Send Message';
        }
    });
})();
