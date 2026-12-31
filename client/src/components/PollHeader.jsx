import { useLocation, useNavigationType } from 'react-router'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { MoreHorizontal } from 'lucide-react'
import { descriptionLinks } from '@/lib/descriptionLinks'

export default function PollHeader({ shareUrl, poll, isCreator, responseCount, onEditClick, onDeleteClick, onScheduleClick, onUnscheduleClick, schedulingMode, submitted, responseRkey, onEditResponse, onDeleteResponse, showCalendarConnect, onConnectGoogleCalendar, connectingCalendar }) {
  const [copied, setCopied] = useState(false)

  const location = useLocation()
  const navigation = useNavigationType()
  const created = isCreator && navigation === 'PUSH' && location.state?.createdPoll && !poll.finalTime
  const heading = useRef(null)
  useEffect(() => {
    if (!created) return
    heading.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [created])

  const scheduleButton = useRef(null)
  const wasScheduling = useRef(false)
  useEffect(() => {
    if (wasScheduling.current && !schedulingMode) scheduleButton.current?.focus()
    wasScheduling.current = schedulingMode
  }, [schedulingMode])

  const [manualCopy, setManualCopy] = useState(false)
  const linkField = useRef(null)
  const copyTimer = useRef(null)
  useEffect(() => () => clearTimeout(copyTimer.current), [])

  async function copyLink() {
    clearTimeout(copyTimer.current)
    try {
      await navigator.clipboard.writeText(shareUrl)
      setManualCopy(false)
      setCopied(true)
      copyTimer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
      setManualCopy(true)
      linkField.current?.focus()
      linkField.current?.select()
    }
  }

  const isOpen = !poll.finalTime
  const shareFirst = isCreator && isOpen && !schedulingMode && responseCount === 0
  const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const copyButton = (
    <Button
      variant={shareFirst ? 'default' : isCreator ? 'outline' : 'ghost'}
      onClick={copyLink}
      aria-live="polite"
      className={shareFirst ? 'bg-primary text-primary-foreground hover:bg-primary-hover' : 'text-foreground-secondary hover:bg-muted'}
    >
      {copied ? 'Copied!' : 'Copy link'}
    </Button>
  )
  const fallback = manualCopy && (
    <div className="w-full min-w-0 space-y-1">
      <p id="copy-help" role="status" className="text-sm">Couldn’t copy automatically. Select and copy the link below.</p>
      <input
        ref={linkField} readOnly autoFocus value={shareUrl} aria-label="Poll link" aria-describedby="copy-help"
        onFocus={event => event.target.select()}
        onClick={event => event.target.select()}
        className="w-full rounded-sm border border-input bg-card px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-ring"
      />
    </div>
  )

  return (
    <div className="space-y-2 sm:space-y-4">
      <div className="flex items-start gap-2">
        <h1 ref={heading} tabIndex={-1} aria-describedby={created ? 'poll-created' : undefined} className="font-bold tracking-tight text-foreground flex-1 min-w-0">
          {poll.title}
        </h1>
        {!isCreator && copyButton}
      </div>
      {!isCreator && fallback}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span className={`px-2.5 py-1 rounded-full font-medium ${isOpen ? 'bg-accent text-primary' : 'bg-muted text-muted-foreground'}`}>
          {isOpen ? 'Open' : 'Scheduled'}
        </span>
        {poll.timezone && (
          <span className="break-all">{viewerZone === poll.timezone ? viewerZone : `Showing times in ${viewerZone}`}</span>
        )}
        {poll.community && <span className="min-w-0 break-words text-foreground-secondary">{poll.community}</span>}
      </div>

      {created && (
        <div className="flex items-center gap-3 flex-wrap">
          <p id="poll-created" className="text-base text-success">Poll created. Share it with your group.</p>
          {copyButton}
          {fallback}
          {location.state.emailUnavailable && (
            <p role="alert" className="text-warning">Notification email could not be enabled. Check this poll for new responses.</p>
          )}
        </div>
      )}

      {/* Description */}
      {poll.description && (
        <p className="text-lg text-foreground-secondary leading-relaxed break-words">
          {descriptionLinks(poll.description).map((part, index) => part.href
            ? <a key={index} href={part.href} target="_blank" rel="noopener noreferrer" className="text-primary-hover underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{part.text}</a>
            : part.text)}
        </p>
      )}

      <div className="flex items-center gap-2 flex-wrap empty:hidden">
        {shareFirst && !created && copyButton}
        {isCreator && isOpen && onScheduleClick && !schedulingMode && (
          <Button
            ref={scheduleButton}
            onClick={onScheduleClick}
            variant={shareFirst ? 'outline' : 'default'}
            className={shareFirst ? 'border-input text-foreground-secondary hover:bg-muted' : 'bg-primary text-primary-foreground hover:bg-primary-hover'}
          >
            Schedule meeting
          </Button>
        )}
        {isCreator && !created && !shareFirst && copyButton}
        {isCreator && !created && fallback}
        {showCalendarConnect && (
          <Button
            variant="outline"
            onClick={onConnectGoogleCalendar}
            disabled={connectingCalendar}
            className="border-input text-foreground-secondary hover:bg-muted gap-1.5"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="3" y="5" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path d="M3 9h18M8 3v4M16 3v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            {connectingCalendar ? 'Connecting…' : 'Google Calendar'}
          </Button>
        )}
        {isCreator && (isOpen || onUnscheduleClick) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Poll actions" className="text-foreground-secondary hover:bg-muted">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {isOpen && onEditClick && <DropdownMenuItem onClick={onEditClick}>Edit poll</DropdownMenuItem>}
              {!isOpen && onUnscheduleClick && (
                <DropdownMenuItem onClick={onUnscheduleClick}>Unschedule meeting</DropdownMenuItem>
              )}
              {onDeleteClick && (
                <DropdownMenuItem onClick={onDeleteClick} className="text-destructive">Delete poll</DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* Response status — inline after poll actions */}
        {submitted && (
          <>
            {(isCreator || showCalendarConnect) && <span className="text-input select-none" aria-hidden="true">·</span>}
            <span className="text-sm text-primary font-medium flex items-center gap-1">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className="shrink-0">
                <path d="M3 8.5L6.5 12L13 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              Saved
            </span>
            {isOpen && !schedulingMode && responseRkey && (
              <>
                <span className="text-input select-none" aria-hidden="true">·</span>
                <button onClick={onEditResponse} className="text-sm text-foreground-secondary hover:text-foreground transition-colors">
                  Edit
                </button>
                <button onClick={onDeleteResponse} className="text-sm text-foreground-secondary hover:text-destructive transition-colors">
                  Delete
                </button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
