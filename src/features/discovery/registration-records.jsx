import { React } from '../../entries/react-runtime.js';

export function RegistrationRecords({ issuer }) {
  const [cursors, setCursors] = React.useState([null]);
  const [attempt, setAttempt] = React.useState(0);
  const [page, setPage] = React.useState(null);
  const before = cursors.at(-1);
  React.useEffect(() => {
    let active = true;
    window.ArtSoulDB.getOrdinaryRegistrationPage(issuer, before)
      .then(result => {
        if (active) setPage({ before, attempt, ...result });
      })
      .catch(() => { if (active) setPage({ before, attempt, error: true }); });
    return () => { active = false; };
  }, [before, attempt, issuer.chain_id, issuer.core_address, issuer.nft_address]);
  const loaded = page?.before === before && page?.attempt === attempt;
  const rows = loaded ? page.data : null;
  if (!before && rows?.length === 0) return null;
  return <section className="registration-records" aria-labelledby="registration-records-heading">
    <h2 id="registration-records-heading">Base Sepolia registrations</h2>
    <p>Read-only records from the new contracts, newest registration first.</p>
    {!loaded && <p role="status">Loading registrations…</p>}
    {loaded && page.error && <p role="status">Registrations are temporarily unavailable.{' '}
      <button type="button" className="btn-secondary" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    {rows?.length > 0 && <ul>{rows.map(row => <li key={row.id}><a href={window.ArtSoulArtworkUrl.artworkPath(row.id, row)}>
      <strong>Artwork #{row.artwork_id}</strong><span>{row.token_id ? `Minted NFT #${row.token_id}` : 'Registration recorded'}</span>
    </a></li>)}</ul>}
    {rows?.length === 0 && <p role="status">No earlier registrations are visible.</p>}
    {(before || (loaded && page.next_before_artwork_id)) && <nav aria-label="Registration pages">
      {before && <button className="btn-secondary" type="button" onClick={() => setCursors(list => list.at(-1) === before ? list.slice(0, -1) : list)}>Newer registrations</button>}
      {loaded && page.next_before_artwork_id && <button className="btn-secondary" type="button"
        onClick={() => setCursors(list => list.at(-1) === before ? [...list, page.next_before_artwork_id] : list)}>Older registrations</button>}
    </nav>}
  </section>;
}
