(() => {
    const heading = document.querySelector('#home h1');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    if (!heading || motion.matches || !Element.prototype.animate) return;

    // Measure the original typeset text so the italic kerning and mobile
    // line breaks stay in place throughout the reveal.
    const box = heading.getBoundingClientRect();
    const letters = [];
    const range = document.createRange();
    for (const word of heading.children) {
        const node = word.firstChild;
        if (node?.nodeType !== Node.TEXT_NODE) continue;
        const style = getComputedStyle(word);
        let offset = 0;
        for (const char of node.data) {
            range.setStart(node, offset);
            offset += char.length;
            range.setEnd(node, offset);
            if (!char.trim()) continue;
            const rect = range.getBoundingClientRect();
            const glyph = document.createElement('i');
            glyph.textContent = char;
            Object.assign(glyph.style, {
                position: 'absolute', left: (rect.left - box.left) + 'px',
                top: (rect.top - box.top + rect.height / 2) + 'px',
                font: style.font, lineHeight: '1', color: 'inherit',
                letterSpacing: 'normal', translate: '0 -50%'
            });
            letters.push(glyph);
        }
    }
    if (!letters.length || !box.width) return;

    const overlay = document.createElement('b');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;user-select:none';
    const timeline = letters.map((glyph, i) => {
        overlay.append(glyph);
        const drift = 0.32 + 0.16 * Math.sin(i * 2.4);
        return glyph.animate([
            { opacity: 0, transform: 'translate(1.35em, .65em) skewX(42deg) scaleX(1.9)', filter: 'blur(.28em)' },
            { offset: .33, opacity: .36, transform: `translate(.62em, ${drift}em) skewX(34deg) scaleX(1.55)`, filter: 'blur(.19em)' },
            { offset: .65, opacity: .84, transform: 'translate(.11em, .065em) skewX(12deg)', filter: 'blur(.075em)' },
            { opacity: 1, transform: 'none', filter: 'blur(0)' }
        ], { duration: 510, delay: 1050 * i / letters.length, fill: 'both' });
    });
    const position = heading.style.position;
    const words = Array.from(heading.children);
    heading.style.position = 'relative';
    words.forEach(word => word.style.opacity = '0');
    heading.append(overlay);

    function restore() {
        if (!overlay.isConnected) return;
        observer.disconnect();
        window.removeEventListener('resize', restore);
        motion.removeEventListener('change', restore);
        overlay.remove();
        words.forEach(word => word.style.removeProperty('opacity'));
        heading.style.position = position;
    }
    const observer = new MutationObserver(restore);
    observer.observe(heading, { childList: true, subtree: true });
    window.addEventListener('resize', restore);
    motion.addEventListener('change', restore);
    timeline.at(-1).finished.then(restore, restore);
})();
