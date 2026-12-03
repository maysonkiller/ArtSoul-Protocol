import { React } from '../../entries/react-runtime.js';

export function sameGalleryRegistration(card, row) {
  return /^0x[0-9a-f]{64}$/.test(row.transaction_hash) && !/^0x0+$/.test(row.transaction_hash) &&
    Number.isSafeInteger(row.block_number) && row.block_number > 0 && Number.isSafeInteger(row.registration_log_index) &&
    row.registration_log_index >= 0 && typeof row.creator === 'string' &&
    card.id === row.id && card.chain_id === row.chain_id && card.artwork_id === row.artwork_id &&
    card.transaction_hash === row.transaction_hash && card.registration_log_index === row.registration_log_index &&
    card.block_number === row.block_number && card.creator?.toLowerCase() === row.creator &&
    (!Object.hasOwn(card, 'core_address') || card.core_address === row.core_address) &&
    (!Object.hasOwn(card, 'nft_address') || card.nft_address === row.nft_address);
}

export function RegistrationRecords({ issuer, galleryCards, onRegistrations }) {
  const [cursors, setCursors] = React.useState([null]);
  const [attempt, setAttempt] = React.useState(0);
  const [page, setPage] = React.useState(null);
  const before = cursors.at(-1);
  React.useEffect(() => {
    let active = true;
    window.ArtSoulDB.getOrdinaryRegistrationPage(issuer, before)
      .then(result => {
        if (active) {
          setPage({ before, attempt, ...result });
          onRegistrations(result.data);
        }
      })
      .catch(() => { if (active) setPage({ before, attempt, error: true }); });
    return () => { active = false; };
  }, [before, attempt, issuer.chain_id, issuer.core_address, issuer.nft_address, onRegistrations]);
  const loaded = page?.before === before && page?.attempt === attempt;
  const rows = loaded ? page.data?.filter(row => !galleryCards.some(card => sameGalleryRegistration(card, row))) : null;
  if (!before && rows?.length === 0 && !page.next_before_artwork_id) return null;
  return <section className="registration-records" aria-labelledby="registration-records-heading">
    <h2 id="registration-records-heading">Base Sepolia registrations</h2>
    <p>Verified registrations from the new contracts, newest first.</p>
    {!loaded && <p role="status">Loading registrations…</p>}
    {loaded && page.error && <p role="status">Registrations are temporarily unavailable.{' '}
      <button type="button" className="btn-secondary" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    {rows?.length > 0 && <ul>{rows.map(row => <li key={row.id}><a href={window.ArtSoulArtworkUrl.artworkPath(row.id, row)}>
      <strong>Artwork #{row.artwork_id}</strong><span>{row.token_id ? `Minted NFT #${row.token_id}` : 'Registration recorded'}</span>
    </a></li>)}</ul>}
    {rows?.length === 0 && <p role="status">No additional registrations on this page.</p>}
    {(before || (loaded && page.next_before_artwork_id)) && <nav aria-label="Registration pages">
      {before && <button className="btn-secondary" type="button" onClick={() => setCursors(list => list.at(-1) === before ? list.slice(0, -1) : list)}>Newer registrations</button>}
      {loaded && page.next_before_artwork_id && <button className="btn-secondary" type="button"
        onClick={() => setCursors(list => list.at(-1) === before ? [...list, page.next_before_artwork_id] : list)}>Older registrations</button>}
    </nav>}
  </section>;
}
