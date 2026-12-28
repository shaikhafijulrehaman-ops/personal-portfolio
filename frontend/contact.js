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
        button.textContent = 'Submitting…';
        status.textContent = 'Saving your message…';
        const controls = ['name', 'email', 'subject', 'message'].map(key => form.elements.namedItem(key));
        controls.forEach(input => input.readOnly = true);
        const restore = () => {
            controls.forEach(input => input.readOnly = false);
            button.disabled = false;
            button.textContent = 'Send Message';
        };
        // Save before confirming receipt. Notification delivery can take over a minute.
        let saved = false;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch('/api/messages', {
                method: 'POST',
                headers: {'Content-Type':'application/json'},
                body: JSON.stringify(fields),
                signal: controller.signal
            });
            if (response.status === 429 || response.status === 400) {
                status.textContent = response.status === 429 ? 'Please wait a minute before trying again.' : 'Please check your email and other fields.';
                restore();
                return;
            }
            saved = response.ok && (await response.json()).saved === true;
        } catch {
            // Fall back to direct delivery if the inbox is unavailable.
        } finally {
            clearTimeout(timeout);
        }
        async function notify() {
            const response = await fetch(target.href, {
                method: 'POST',
                headers: { Accept: 'application/json' },
                body: new URLSearchParams(fields),
                keepalive: true
            });
            if (!response.ok || String((await response.json()).success) !== 'true') throw new Error('Unconfirmed');
        }
        if (saved) {
            notify().catch(() => console.warn('Email notification unconfirmed. Message saved in inbox.'));
            form.reset();
            status.textContent = 'Thank you! Your message has been received.';
            restore();
            return;
        }
        const link = document.createElement('a');
        link.href = 'mailto:' + recipient + '?subject=' + encodeURIComponent(fields.subject)
            + '&body=' + encodeURIComponent(fields.message + '\n\n' + fields.name + '\n' + fields.email);
        link.textContent = recipient;
        status.replaceChildren('Trying email delivery. You can also contact ', link, '.');
        button.textContent = 'Checking email…';
        let timer;
        try {
            await Promise.race([notify(),new Promise((_,reject) => { timer = setTimeout(reject, 7000); })]);
            status.textContent = 'Thank you! Your message has been sent.';
            form.reset();
        } catch {
            status.replaceChildren('Email may still arrive. For direct contact, email ', link, '.');
        } finally {
            clearTimeout(timer);
            restore();
        }
    });
})();
