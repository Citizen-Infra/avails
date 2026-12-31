import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { AccountChangedError, disconnectAssistant, listAssistants, signOut } from '@/lib/api'

export default function AccountDialog({ session }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" className="border-primary text-base text-primary">Account</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="min-w-0 pr-10">
          <DialogTitle>Your account</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {session.handle ? `@${session.handle}` : session.did}
          </DialogDescription>
        </DialogHeader>
        <AccountActions key={session.did} did={session.did} />
      </DialogContent>
    </Dialog>
  )
}

function AccountActions({ did }) {
  const [accountChanged, setAccountChanged] = useState(false)
  const [assistants, setAssistants] = useState(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmId, setConfirmId] = useState(null)

  useEffect(() => {
    let active = true
    listAssistants(did)
      .then(items => { if (active) setAssistants(items) })
      .catch(err => {
        if (!active) return
        if (err instanceof AccountChangedError) setAccountChanged(true)
        else setLoadFailed(true)
      })
    return () => { active = false }
  }, [did])

  async function handleSignOut() {
    setBusy(true)
    try {
      await signOut(did)
      window.location.href = '/'
    } catch (err) {
      if (err instanceof AccountChangedError) return setAccountChanged(true)
      setError('Could not sign out. Reload and try again.')
      setBusy(false)
    }
  }

  async function disconnect(id) {
    setBusy(true)
    setError('')
    try {
      await disconnectAssistant(id, did)
      setAssistants(items => items.filter(item => item.id !== id))
      setConfirmId(null)
    } catch (err) {
      if (err instanceof AccountChangedError) return setAccountChanged(true)
      setError('Could not disconnect this assistant. Reopen Account to check its status.')
    } finally {
      setBusy(false)
    }
  }

  if (accountChanged) {
    return (
      <div className="space-y-2">
        <p role="alert">Your account changed. Reload this page to see the current account.</p>
        <Button onClick={() => window.location.reload()}>Reload page</Button>
      </div>
    )
  }

  return (
    <>
      <div className="space-y-2">
        <p>Signing out of this browser leaves your assistants connected.</p>
        <Button variant="outline" disabled={busy} onClick={handleSignOut}>Sign out of this browser</Button>
      </div>
      <section className="min-w-0 space-y-2 border-t pt-4">
        <h2 className="text-base font-semibold">Connected assistants</h2>
        {loadFailed ? <p role="alert">Could not load assistants. Reopen Account to try again.</p>
          : !assistants ? <p role="status">Loading assistants…</p>
          : !assistants.length ? <p role="status">No assistants connected.</p>
          : <>
            <p className="text-muted-foreground">Apps supply their own names. Check the address and connection details before disconnecting.</p>
            <ul className="divide-y">
              {assistants.map(({ id, name, redirectOrigin, connectedAt }) => (
                <li key={id} className="space-y-1 py-3 wrap-anywhere">
                  <strong><bdi>{name}</bdi></strong>
                  {redirectOrigin && <p><bdi>{redirectOrigin}</bdi></p>}
                  <p className="text-muted-foreground">
                    Connection {id.slice(-8)}{connectedAt != null && ` · ${new Date(connectedAt).toLocaleString()}`}
                  </p>
                  {confirmId === id ? <>
                    <p>Disconnect this assistant? You’ll need to approve it again to reconnect.</p>
                    <div className="flex flex-wrap gap-2">
                      <Button disabled={busy} variant="outline" onClick={() => setConfirmId(null)}>Cancel</Button>
                      <Button disabled={busy} variant="destructive" onClick={() => disconnect(id)}>Confirm disconnect</Button>
                    </div>
                  </> : <Button disabled={busy} variant="outline" onClick={() => setConfirmId(id)}>
                    Disconnect<span className="sr-only"> {name}, connection {id.slice(-8)}</span>
                  </Button>}
                </li>
              ))}
            </ul>
          </>}
      </section>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </>
  )
}
