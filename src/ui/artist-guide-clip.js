// Enable only when the final recording and its approved artwork URL are both reviewed.
export const artistGuideClip = null;

export function openArtistClip(doc, clip, opener) {
    const dialog = doc.createElement('dialog');
    dialog.setAttribute('aria-label', 'Artist video guide');
    const video = doc.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.muted = true;
    video.preload = 'metadata';
    video.tabIndex = 0;
    video.setAttribute('aria-label', 'Artist guide recording');
    video.style.maxWidth = '100%';
    video.src = clip.src;
    dialog.append(video);
    const list = doc.createElement('ol');
    for (const [seconds, title, route] of [
        [0, 'Create a profile', '/profile'],
        [17, 'Prepare an artwork', '/upload'],
        [34, 'Find a work', '/gallery#all'],
        [47, 'Read and share', clip.artworkPath]
    ]) {
        const item = doc.createElement('li');
        const seek = doc.createElement('button');
        seek.type = 'button';
        seek.textContent = title;
        seek.addEventListener('click', () => { video.currentTime = seconds; video.focus(); });
        const link = doc.createElement('a');
        link.href = route;
        link.textContent = 'Open screen';
        link.setAttribute('aria-label', 'Open screen: ' + title);
        item.append(seek, ' ', link);
        list.append(item);
    }
    const close = doc.createElement('button');
    close.type = 'button';
    close.textContent = 'Close video';
    close.onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
        video.pause();
        dialog.remove();
        opener.focus();
    }, {once:true});
    dialog.append(list, close);
    doc.body.append(dialog);
    dialog.showModal();
}
