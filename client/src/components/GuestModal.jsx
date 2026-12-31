import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

export default function GuestModal({ open, onOpenChange, onSubmit, submitting, error }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')

  const nameField = useRef(null)
  const emailField = useRef(null)
  useEffect(() => {
    if (!error || submitting || !open) return
    const field = /email/i.test(error) ? emailField : nameField
    field.current?.focus()
  }, [error, submitting, open])

  useEffect(() => {
    if (!open) setEmail('')
  }, [open])

  function handleSubmit(e) {
    e.preventDefault()
    if (!name.trim()) return
    onSubmit({ name: name.trim(), email: email.trim() || undefined })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto bg-card">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold text-foreground">Continue as guest</DialogTitle>
          <p className="text-sm text-foreground-secondary">
            Your name and times are public on AT Protocol. You can use a nickname.
          </p>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 pt-2">
          <div className="space-y-2">
            <Label htmlFor="guest-name" className="text-base text-foreground">Name</Label>
            <Input
              id="guest-name"
              ref={nameField}
              maxLength={100}
              readOnly={submitting}
              placeholder="Your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
              className="border-input text-base focus-visible:ring-ring"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="guest-email" className="text-base text-foreground-secondary">
              Email address <span className="text-muted-foreground">(optional — for calendar invite)</span>
            </Label>
            <Input
              aria-describedby="email-use"
              id="guest-email"
              ref={emailField}
              maxLength={200}
              readOnly={submitting}
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="border-input text-base focus-visible:ring-ring"
            />
            <p id="email-use" className="text-sm text-foreground-secondary">
              Avails keeps this address private for invitations, updates and cancellations. <a href="/privacy" target="_blank" rel="noreferrer" className="underline">Privacy details</a>
            </p>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button
            type="submit"
            disabled={!name.trim() || submitting}
            className="w-full bg-primary text-primary-foreground hover:bg-primary-hover text-base py-3 rounded-lg"
          >
            {submitting ? 'Saving...' : 'Save availability'}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
