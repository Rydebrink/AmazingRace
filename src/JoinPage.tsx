import { useState } from 'react'

export default function JoinPage() {
  const [code, setCode] = useState('')

  return (
    <main className="join">
      <div className="badge">Race Day</div>
      <h1>Ready, set, go.</h1>
      <p className="lead">Enter the game code from your game master to join your team.</p>

      <form
        className="join-form"
        onSubmit={(e) => {
          e.preventDefault()
        }}
      >
        <label htmlFor="code">Game code</label>
        <input
          id="code"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={8}
          placeholder="e.g. SUMMER"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
        <button type="submit" disabled>
          Join game
        </button>
        <p className="note">Joining opens soon. The app is being built.</p>
      </form>
    </main>
  )
}
