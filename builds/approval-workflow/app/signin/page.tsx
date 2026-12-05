export default function SignIn() {
  return (
    <div className="card pad" style={{ maxWidth: 480 }}>
      <h1>Sign in</h1>
      <p className="muted">
        This reference build uses the development sign-in switcher above. Production sign-in (Google, limited to your
        company domain) is listed in the blueprint&apos;s Phase 1 prompt but is not part of this test build.
      </p>
    </div>
  );
}
