import Logo from '@/components/Logo'
export default function Terms() {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border">
        <div className="max-w-3xl mx-auto px-6 h-16 flex items-center justify-between">
          <a href="/" className="flex items-center gap-2.5">
            <Logo size={32} />
            <span className="text-xl font-bold tracking-tight text-foreground">Avails</span>
          </a>
          <nav className="flex items-center gap-6 text-base text-foreground-secondary">
            <a href="/about" className="hover:text-foreground transition-colors">About</a>
          </nav>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-12 space-y-8">
        <h1 className="text-4xl font-bold text-foreground tracking-tight">Terms of Service</h1>
        <p className="text-base text-foreground-secondary">Last updated: December 31, 2026</p>

        <div className="space-y-6 text-base text-foreground leading-relaxed">
          <section className="space-y-3">
            <h2 className="text-xl font-semibold">What this is</h2>
            <p>Avails is a free, open-source scheduling tool operated by <a href="https://github.com/Citizen-Infra" className="text-primary underline underline-offset-2" target="_blank" rel="noopener noreferrer">Citizen Infrastructure</a>. These terms cover your use of avails.citizeninfra.org. The former address, avails.zhgnv.com, now redirects here.</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Your data</h2>
            <p>Polls you create are stored in your AT Protocol PDS. You own your data. Avails acts as a client that reads and writes records on your behalf with your authorization. You can revoke access at any time.</p>
            <p>Your name and selected times are public records in the Avails service repository or the organizer’s repository. Avails stores new poll email addresses privately for scheduling messages. See the <a className="underline" href="/privacy">privacy policy</a> for details.</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Service availability</h2>
            <p>Avails is provided as-is. We make reasonable efforts to keep the service running but make no guarantees of uptime or availability. Public poll records can remain available through AT Protocol if Avails goes offline. Private email notifications depend on the Avails service.</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Acceptable use</h2>
            <p>Use avails for scheduling. Don't use it to spam, harass, or create polls with harmful content. We reserve the right to remove content or restrict access if necessary.</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Google Calendar</h2>
            <p>Avails' use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" className="text-primary underline underline-offset-2" target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a>, including the Limited Use requirements. Calendar data is processed in your browser only and is not stored or transmitted to our servers.</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Open source</h2>
            <p>The avails source code is available under the AGPL-3.0 license at <a href="https://github.com/Citizen-Infra/avails" className="text-primary underline underline-offset-2" target="_blank" rel="noopener noreferrer">github.com/Citizen-Infra/avails</a>. You are free to self-host your own instance.</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Changes</h2>
            <p>We may update these terms. Changes will be reflected on this page with an updated date. Continued use of avails after changes constitutes acceptance.</p>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Contact</h2>
            <p>Questions about these terms? Open an issue on <a href="https://github.com/Citizen-Infra/avails/issues" className="text-primary underline underline-offset-2" target="_blank" rel="noopener noreferrer">GitHub</a> or contact hello@citizeninfra.org.</p>
          </section>
        </div>
      </main>
    </div>
  )
}
