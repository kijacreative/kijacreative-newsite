import Link from "next/link";
export default function ScanUnavailable() {
  return (
    <main id="main" className="gi-wrap gi-progress">
      <p className="gi-eyebrow">Your analysis</p>
      <h1 className="gi-h1">This result is not available</h1>
      <p className="gi-lede">The link may have been typed a little differently, or the result may have closed. Results stay open for seven days.</p>
      <p>
        <Link className="gi-btn" href="/">
          Analyze a website
        </Link>
      </p>
    </main>
  );
}
