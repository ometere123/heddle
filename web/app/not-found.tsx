import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="shell page-narrow">
      <h1 className="h1-page">Nothing here.</h1>
      <p className="lede lede--tight">That page does not exist. Nothing moved.</p>
      <p className="btn-row">
        <Link className="btn" href="/">Go home</Link>
        <Link className="btn btn--ghost" href="/proof">See the proof</Link>
      </p>
    </div>
  );
}
