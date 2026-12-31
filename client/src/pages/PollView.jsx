import { pollPath, responseKeys } from '@/lib/pollPath'
import Logo from '@/components/Logo'
import { useEffect, useState, useCallback, useMemo } from 'react'
import { useParams } from 'react-router'
import { resolvePollSlug, getPoll, getSession, submitResponse, updateResponse, finalizePoll, unfinalizePoll, deleteResponse, publishToCommunityFeed, setGoogleCalendarEvent, getCommunities, updatePoll, setMeetingLink } from '@/lib/api'
import {
  isGoogleConfigured,
  requestGoogleAccess,
  fetchBusyTimes,
  listWritableCalendars,
  insertEvent,
  deleteEvent,
  GOOGLE_SCOPES,
} from '@/lib/googleCalendar'
import { convertPollTimesToViewer, getViewerTimezone } from '@/lib/timezone'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import AvailGrid from '@/components/AvailGrid'
import SchedulingGrid from '@/components/SchedulingGrid'
import NameEntry from '@/components/NameEntry'
import PollHeader from '@/components/PollHeader'
import ResponsePanel from '@/components/ResponsePanel'
import EditPollDialog from '@/components/EditPollDialog'
import DeletePollDialog from '@/components/DeletePollDialog'
import DeleteResponseDialog from '@/components/DeleteResponseDialog'
import UnscheduleDialog from '@/components/UnscheduleDialog'
import GuestModal from '@/components/GuestModal'
import MeetingLinkField, { jitsiSuggestionFor } from '@/components/MeetingLinkField'

const EMPTY_SET = new Set()

// The host of a meeting link, for display beside "Join the call". A Zoom link
// carrying a passcode query string is unreadable in full; the anchor keeps the
// whole URL. Falls back to the raw value if it will not parse — the server
// validated it, so an unparseable one reaching here means something is wrong,
// and hiding it would be worse than showing it.
function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export default function PollView() {
  const { did, rkey, slug } = useParams()
  if (slug) return <SharedPoll key={slug} slug={slug} />
  return <Poll key={pollPath({ did, rkey })} did={did} rkey={rkey} />
}

function SharedPoll({ slug }) {
  const [identity, setIdentity] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    resolvePollSlug(slug, controller.signal).then(setIdentity).catch(err => {
      if (!controller.signal.aborted) setError(err.message)
    })
    return () => controller.abort()
  }, [slug])
  if (error) return <main className="mx-auto max-w-lg p-6"><p role="alert">{error}</p><a href="/">Go to Avails</a></main>
  if (!identity) return <p role="status" className="p-6 text-center">Loading poll…</p>
  return <Poll did={identity.did} rkey={identity.rkey} />
}

function Poll({ did, rkey }) {
  const [slug, setSlug] = useState(null)
  const storageKeys = useMemo(() => responseKeys({ did, rkey }), [did, rkey])
  const shareUrl = window.location.origin + pollPath({ did, rkey, slug })

  const [poll, setPoll] = useState(null)
  const converted = useMemo(() => {
    if (!poll) return null
    const range = poll.timeRange || { start: poll.earliestTime || '09:00', end: poll.latestTime || '17:00' }
    return convertPollTimesToViewer(poll.dates || [], range, poll.timezone, poll.slotMinutes || poll.slotDuration || 30)
  }, [poll])
  const [responses, setResponses] = useState([])
  const [session, setSession] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Restore prior-submission identity from localStorage so guests can
  // edit/delete their response after a refresh. Signed-in users match by
  // DID in a later effect; this is the fallback for anonymous responders.
  const [savedResponse] = useState(() => {
    try {
      for (const key of storageKeys) {
        const raw = localStorage.getItem(key)
        if (raw) {
          const { responseRkey, name, did } = JSON.parse(raw)
          return { responseRkey, name, did }
        }
      }
      return null
    } catch {
      return null
    }
  })

  const [participant, setParticipant] = useState(
    savedResponse?.name
      ? { name: savedResponse.name, did: savedResponse.did }
      : null
  )
  const [beforeEdit, setBeforeEdit] = useState(null)
  const [mySlots, setMySlots] = useState(new Set())
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [emailWarning, setEmailWarning] = useState(null)
  const [submitError, setSubmitError] = useState(null)
  const [editing, setEditing] = useState(false)
  const [responseRkey, setResponseRkey] = useState(savedResponse?.responseRkey || null)

  const [pinnedName, setPinnedName] = useState(null)
  const [focusedName, setFocusedName] = useState(null)
  const [hoverSlot, setHoverSlot] = useState(null)
  const [datePage, setDatePage] = useState(0)
  const [schedulingMode, setSchedulingMode] = useState(false)
  const [schedulingSlots, setSchedulingSlots] = useState([])
  const [schedulingLoading, setSchedulingLoading] = useState(false)
  const [schedulingError, setSchedulingError] = useState(null)
  const [showEditPoll, setShowEditPoll] = useState(false)
  const [showDeletePoll, setShowDeletePoll] = useState(false)
  const [showDeleteResponse, setShowDeleteResponse] = useState(false)
  const [showUnschedule, setShowUnschedule] = useState(false)
  const [showGuestModal, setShowGuestModal] = useState(false)
  const [saveNotice, setSaveNotice] = useState(null)
  const [calendarCleanupWarning, setCalendarCleanupWarning] = useState(null) // best-effort google-delete notice
  // Meeting link (#19). `draft` is what the field holds in either place;
  // `editing` is only the result card's inline editor being open.
  const [meetingUrlDraft, setMeetingUrlDraft] = useState('')
  const [editingMeetingUrl, setEditingMeetingUrl] = useState(false)
  const [meetingUrlSaving, setMeetingUrlSaving] = useState(false)
  const [meetingUrlError, setMeetingUrlError] = useState(null)
  // Community-feed publish (#5 sub-project F). feedPublished starts null and
  // derives from the loaded record; a toggle sets it explicitly.
  const [publishingToFeed, setPublishingToFeed] = useState(false)
  const [feedError, setFeedError] = useState(null)
  const [feedPublished, setFeedPublished] = useState(null)
  // Community linking (#138): the creator can set/change/clear the poll's community.
  const [communities, setCommunities] = useState([])
  const [savingCommunity, setSavingCommunity] = useState(false)
  const [communityError, setCommunityError] = useState(null)
  const [showBreakdown, setShowBreakdown] = useState(false)

  useEffect(() => {
    getCommunities().then(setCommunities).catch(() => setCommunities([]))
  }, [])

  const [calendarEvents, setCalendarEvents] = useState([])
  const [calendarConnected, setCalendarConnected] = useState(false)
  const [connectingCalendar, setConnectingCalendar] = useState(false)

  // New: calendar-write feature
  const [googleToken, setGoogleToken] = useState(null)
  const [writableCalendars, setWritableCalendars] = useState(null)  // null = not yet fetched, [] = none
  const [chosenCalendarId, setChosenCalendarId] = useState('none')
  const [googleEventLink, setGoogleEventLink] = useState(null)      // set on successful insert (used by Task 4)
  const [calendarInsertError, setCalendarInsertError] = useState(null)
  const [retryingCalendar, setRetryingCalendar] = useState(false)

  // Google Calendar
  async function connectGoogleCalendar({ forEvent = false } = {}) {
    setConnectingCalendar(true)
    try {
      const scope = forEvent ? GOOGLE_SCOPES.EVENTS : GOOGLE_SCOPES.READONLY
      const token = await requestGoogleAccess(scope)
      setGoogleToken(token)
      const result = await fetchBusyTimes(token, converted.dates, getViewerTimezone())
      setCalendarEvents(result)
      setCalendarConnected(true)
      // Fetch writable calendars for the picker
      try {
        const cals = await listWritableCalendars(token)
        setWritableCalendars(cals)
        // Restore last-used choice from localStorage if it's still in the list
        const lastId = localStorage.getItem('avails:lastCalendarId')
        if (lastId && lastId !== 'none' && cals.some(c => c.id === lastId)) {
          setChosenCalendarId(lastId)
        } else {
          setChosenCalendarId('none')
        }
      } catch (err) {
        console.warn('[avails] listWritableCalendars failed:', err)
        setWritableCalendars([])
      }
    } catch (err) {
      console.error('Google Calendar error:', err)
    } finally {
      setConnectingCalendar(false)
    }
  }

  // Normalize responses — corrupted PDS records may be missing slots/name
  function normalizeResponses(responses) {
    return (responses || []).map(r => ({
      ...r,
      slots: Array.isArray(r.slots) ? r.slots : [],
      name: r.name || 'Unknown',
    }))
  }

  const fetchData = useCallback(async () => {
    try {
      const [pollData, sessionData] = await Promise.all([
        getPoll(did, rkey),
        getSession().catch(() => null),
      ])
      setSlug(pollData.slug)
      setPoll(pollData.poll)
      setResponses(normalizeResponses(pollData.responses))
      setSession(sessionData)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [did, rkey])

  useEffect(() => {
    fetchData().then(() => {
      // Auto-set participant for signed-in users — skip name entry
    })
  }, [fetchData])

  // When session + responses load, auto-populate participant and find existing response
  useEffect(() => {
    if (session?.did && session?.handle && !participant && !submitted) {
      setParticipant({
        name: session.handle,
        did: session.did,
      })

      // Find existing response by this user (match by DID or name/handle)
      const myResponse = responses.find(r =>
        r.did === session.did ||
        r.name === session.handle ||
        r.name === session.did
      )
      if (myResponse) {
        const rk = myResponse.uri?.split('/').pop()
        if (rk) {
          setResponseRkey(rk)
          const viewerSlots = converted.toViewer(myResponse.slots)
          setMySlots(new Set(viewerSlots))
          setSubmitted(true)
        }
      }
    }
  }, [session, responses, participant, submitted, converted])

  // Restore prior submission (guest OR signed-in) by matching the localStorage
  // rkey against the loaded responses. This is authoritative — if the rkey
  // matches a response, it is definitely the viewer's. Signed-in users hit
  // this path alongside the DID-based effect above; whichever finds first wins.
  //
  // Must NOT run while `editing` is true — otherwise clicking Edit (which
  // flips submitted=false) re-triggers the effect, restores the stored
  // slots, and snaps submitted back to true, cancelling the edit silently.
  useEffect(() => {
    if (!responseRkey || submitted || editing || responses.length === 0) return
    const mine = responses.find(r => r.uri?.split('/').pop() === responseRkey)
    if (mine) {
      const viewerSlots = converted.toViewer(mine.slots)
      setMySlots(new Set(viewerSlots))
      setSubmitted(true)
      if (!participant) {
        setParticipant({ name: mine.name, did: mine.did })
      }
    } else {
      // Stale rkey — response was deleted server-side or the PDS lost it.
      // Clear local state so the user can re-submit without confusion.
      storageKeys.forEach(key => localStorage.removeItem(key))
      setResponseRkey(null)
    }
  }, [responseRkey, responses, submitted, editing, participant, converted, storageKeys])

  // Compute which grid slots fall within the scheduled time
  // Must be before early returns to maintain stable hook order
  const scheduledSlots = useMemo(() => {
    if (!poll?.finalTime || !poll?.finalDuration) return EMPTY_SET
    const start = Date.parse(poll.finalTime)
    const end = start + poll.finalDuration * 60000
    const slots = new Set()
    for (const key of converted.byViewer.keys()) {
      const instant = Date.parse(key)
      if (instant >= start && instant < end) slots.add(key)
    }
    return slots
  }, [poll, converted])

  function handleSave() {
    if (editing) return handleUpdate()
    if (participant) return doSubmit(participant)
    setSubmitError(null)
    setShowGuestModal(true)
  }

  async function doSubmit(info) {
    if (!info || mySlots.size === 0) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      // Convert viewer's local slot keys to creator's timezone for storage
      const creatorSlots = converted.toCreator(mySlots)
      if (creatorSlots.length !== mySlots.size) throw new Error('The poll times changed. Reload and check your selection.')
      const result = await submitResponse(did, rkey, {
        name: info.name,
        email: info.email,
        slots: creatorSlots,
        ...(info.did && { did: info.did }),
      })
      setParticipant({ name: info.name, did: info.did })
      setEmailWarning(null)
      setShowGuestModal(false)
      if (result.responseRkey) {
        setResponseRkey(result.responseRkey)
        try {
          localStorage.setItem(
            storageKeys[0],
            JSON.stringify({
              responseRkey: result.responseRkey,
              name: info.name,
              did: info.did,
            })
          )
        } catch {}
      }
      setSubmitted(true)
      setSaveNotice(result.emailUnavailable
        ? { warning: true, text: 'Availability saved without email invitations. Check this link for the final time.' }
        : { text: 'Availability saved.' })
      // Refresh responses
      const updated = await getPoll(did, rkey)
      setResponses(normalizeResponses(updated.responses))
    } catch (err) {
      setSubmitError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleUpdate() {
    if (!participant || mySlots.size === 0 || !responseRkey) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const creatorSlots = converted.toCreator(mySlots)
      if (creatorSlots.length !== mySlots.size) throw new Error('The poll times changed. Reload and check your selection.')
      await updateResponse(did, rkey, responseRkey, {
        name: participant.name,
        slots: creatorSlots,
        ...(participant.did && { did: participant.did }),
      })
      setBeforeEdit(null)
      setEditing(false)
      setSubmitted(true)
      setSaveNotice({ text: 'Changes saved.' })
      // Refresh responses
      const updated = await getPoll(did, rkey)
      setResponses(normalizeResponses(updated.responses))
    } catch (err) {
      setSubmitError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  // mySlots already contains the saved response. Keep that exact selection
  // for Cancel, including when two guests have the same display name.
  function handleStartEdit() {
    setSaveNotice(null)
    setBeforeEdit(mySlots)
    setSubmitError(null)
    setEditing(true)
    setSubmitted(false)
  }

  function cancelEdit() {
    setMySlots(beforeEdit)
    setBeforeEdit(null)
    setSubmitError(null)
    setEditing(false)
    setSubmitted(true)
  }

  function changeSlots(next) {
    setFocusedName(null)
    setPinnedName(null)
    setMySlots(next)
  }

  function handleDeleteResponse() {
    if (!responseRkey) return
    setShowDeleteResponse(true)
  }

  // Actual deletion — runs from the dialog's confirm. Throwing surfaces the
  // error inline in the dialog rather than leaving it silent.
  async function confirmDeleteResponse() {
    const result = await deleteResponse(did, rkey, responseRkey)
    setEmailWarning(result.contactCleanupPending ? 'Response deleted. Private email cleanup could not be confirmed.' : null)
    setResponseRkey(null)
    setSaveNotice(null)
    setMySlots(new Set())
    setSubmitted(false)
    setParticipant(null)
    storageKeys.forEach(key => localStorage.removeItem(key))
    const updated = await getPoll(did, rkey)
    setResponses(normalizeResponses(updated.responses))
  }

  async function insertGoogleEvent({ finalTime, finalDuration, tokenOverride }) {
    const tz = poll?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
    const startDt = new Date(finalTime)
    const endDt = new Date(startDt.getTime() + finalDuration * 60 * 1000)
    const pollUrl = shareUrl

    const eventBody = {
      summary: poll.title,
      description: [poll.description, `View poll: ${pollUrl}`].filter(Boolean).join('\n\n'),
      start: { dateTime: startDt.toISOString(), timeZone: tz },
      end: { dateTime: endDt.toISOString(), timeZone: tz },
      source: { url: pollUrl, title: 'View poll' },
    }

    const token = tokenOverride || googleToken
    try {
      const created = await insertEvent(token, chosenCalendarId, eventBody)
      setGoogleEventLink({
        url: created.htmlLink,
        calendarSummary: writableCalendars?.find(c => c.id === chosenCalendarId)?.summary || 'calendar',
      })
      localStorage.setItem('avails:lastCalendarId', chosenCalendarId)
      // Persist event id + calendar id on the poll record so unschedule can auto-cancel.
      // Best-effort — failure leaves the event untracked but in place.
      try {
        await setGoogleCalendarEvent(did, rkey, created.id, chosenCalendarId)
      } catch (err) {
        console.warn('[avails] setGoogleCalendarEvent failed (event created but not tracked):', err)
      }
    } catch (err) {
      console.error('[avails] insertEvent failed:', err)
      setCalendarInsertError(err.message || 'Could not add to calendar')
    }
  }

  async function handleScheduleConfirm() {
    if (schedulingSlots.length === 0) return
    setSchedulingLoading(true)
    setSchedulingError(null)
    setCalendarInsertError(null)
    try {
      const mins = poll.slotMinutes || poll.slotDuration || 30
      const finalTime = new Date(schedulingSlots[0]).toISOString()
      const finalDuration = schedulingSlots.length * mins

      // 1) PDS finalize + .ics emails. Source of truth. The meeting link rides
      // along so the FIRST invite already carries it — adding one afterwards
      // costs everyone a second email.
      const link = meetingUrlDraft.trim()
      const delivery = await finalizePoll(did, rkey, finalTime, finalDuration, link || undefined)
      setEmailWarning(delivery.emailUnavailable ? 'Meeting scheduled. Some invitations may not have been sent.' : null)
      setSchedulingMode(false)
      setSchedulingSlots([])
      setMeetingUrlDraft('')

      // 2) Optional Google Calendar insert. Independent — never rolls back the schedule.
      if (chosenCalendarId !== 'none' && googleToken) {
        await insertGoogleEvent({ finalTime, finalDuration })
      }

      fetchData()
    } catch (err) {
      setSchedulingError(err.message)
    } finally {
      setSchedulingLoading(false)
    }
  }

  // Save a link on an ALREADY scheduled poll. Separate from finalize because
  // the server sends a different message for it: "the link changed", not "the
  // meeting is booked". An unchanged value is a no-op there, so opening the
  // editor and closing it again mails nobody.
  async function handleSaveMeetingLink() {
    if (meetingUrlSaving) return
    setMeetingUrlSaving(true)
    setMeetingUrlError(null)
    try {
      const delivery = await setMeetingLink(did, rkey, meetingUrlDraft.trim())
      setEmailWarning(delivery.emailUnavailable ? 'Link saved. Some participants may not have received the update.' : null)
      setEditingMeetingUrl(false)
      fetchData()
    } catch (err) {
      // The server owns what counts as a valid link, so show its wording.
      setMeetingUrlError(err.message || 'Could not save the meeting link')
    } finally {
      setMeetingUrlSaving(false)
    }
  }

  function openMeetingLinkEditor() {
    setMeetingUrlDraft(poll?.meetingUrl || '')
    setMeetingUrlError(null)
    setEditingMeetingUrl(true)
  }

  async function retryCalendarInsert() {
    if (!poll?.finalTime || !poll?.finalDuration) return
    if (chosenCalendarId === 'none') return
    if (retryingCalendar) return
    setCalendarInsertError(null)
    setRetryingCalendar(true)
    try {
      // Refresh token first — expired GIS tokens are the most common retry-failure cause.
      let token = googleToken
      try {
        token = await requestGoogleAccess(GOOGLE_SCOPES.EVENTS)
        setGoogleToken(token)
      } catch (err) {
        console.warn('[avails] token refresh on retry failed, falling back to existing token:', err)
      }
      if (!token) {
        setCalendarInsertError('Connect Google Calendar to retry')
        return
      }
      await insertGoogleEvent({ finalTime: poll.finalTime, finalDuration: poll.finalDuration, tokenOverride: token })
    } finally {
      setRetryingCalendar(false)
    }
  }

  function handleUnschedule() {
    setShowUnschedule(true)
  }

  // Actual unschedule — runs from the dialog's confirm. unfinalizePoll throwing
  // surfaces inline in the dialog; the Google deletion below stays best-effort
  // (must never roll back the unschedule — see CLAUDE.md).
  async function confirmUnschedule() {
    // Capture before unfinalize strips them from the record
    const googleEventId = poll?.googleEventId
    const googleCalendarId = poll?.googleCalendarId

    const delivery = await unfinalizePoll(did, rkey)
    setEmailWarning(delivery.emailUnavailable ? 'Schedule cleared. Some participants may not have received the cancellation.' : null)

    // Best-effort: remove the Google Calendar event. Failure here doesn't roll back the unschedule.
    if (googleEventId && googleCalendarId) {
      try {
        let token = googleToken
        try {
          token = await requestGoogleAccess(GOOGLE_SCOPES.EVENTS)
          setGoogleToken(token)
        } catch (err) {
          console.warn('[avails] token request for unschedule failed:', err)
        }
        if (!token) throw new Error('No Google token')
        await deleteEvent(token, googleCalendarId, googleEventId)
      } catch (err) {
        console.warn('[avails] deleteEvent on unschedule failed:', err)
        setCalendarCleanupWarning("Meeting unscheduled. We couldn't remove the event from Google Calendar automatically. Please delete it there manually.")
      }
    }

    fetchData()
  }

  async function handlePublishToCommunityFeed(next) {
    setPublishingToFeed(true)
    setFeedError(null)
    try {
      const result = await publishToCommunityFeed(did, rkey, next)
      setFeedPublished(result.published)
    } catch (err) {
      console.error('Community feed publish error:', err)
      setFeedError(err.message || 'Failed to update the community feed')
    } finally {
      setPublishingToFeed(false)
    }
  }

  // Link / relink / unlink the poll's community. `next` is a community id, or ''
  // to unlink. Optimistically reflects the change so the feed control appears.
  async function handleSetCommunity(next) {
    setSavingCommunity(true)
    setCommunityError(null)
    try {
      await updatePoll(did, rkey, { community: next })
      setPoll(prev => ({ ...prev, community: next }))
    } catch (err) {
      console.error('Set community error:', err)
      setCommunityError(err.message || 'Failed to update the community')
    } finally {
      setSavingCommunity(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-foreground border-t-transparent" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <div className="max-w-sm w-full rounded-xl border border-border bg-background p-8 text-center space-y-4">
          <p className="text-lg font-medium text-foreground">Couldn't load this poll</p>
          <p className="text-sm text-muted-foreground">{error}</p>
          <div className="flex items-center justify-center gap-3 pt-1">
            <Button
              onClick={() => { setError(null); setLoading(true); fetchData() }}
              className="bg-primary text-primary-foreground hover:bg-primary-hover rounded-lg"
            >
              Try again
            </Button>
            <a href="/" className="text-sm text-foreground-secondary hover:text-foreground underline underline-offset-2">
              Go home
            </a>
          </div>
        </div>
      </div>
    )
  }

  if (!poll) return null

  const isOpen = !poll.finalTime
  const isCreator = session?.did === did
  const feedIsPublished = feedPublished === null ? !!poll.communityFeedPublishedAt : feedPublished
  const communityName = communities.find(c => c.id === poll.community)?.name || poll.community
  // Convert response slot keys to viewer's timezone
  const viewerResponses = responses.map(r => ({
    ...r,
    slots: converted.toViewer(r.slots),
  }))

  // Hide others' responses from the grid until the viewer submits their own,
  // if the creator opted in. Applies only while poll is open and viewer hasn't submitted.
  const hideOthers = poll.hideResponsesUntilSubmit && isOpen && !submitted && !isCreator
  const showResponseControls = isOpen && !schedulingMode && !submitted
  const gridResponses = hideOthers ? [] : viewerResponses

  const gridProps = {
    page: datePage,
    setPage: setDatePage,
    dates: converted.dates,
    times: converted.times,
    validSlots: converted.byViewer,
    slotMinutes: poll.slotMinutes || poll.slotDuration || 30,
    responses: gridResponses,
    calendarEvents,
    focusedName,
    scheduledSlots,
  }

  return (
    <div className="avails-poll min-h-screen bg-background">
      {/* Header */}
      <header className="border-b border-border">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <a href="/" className="flex items-center gap-2.5">
            <Logo size={32} />
            <span className="text-xl font-bold tracking-tight text-foreground">Avails</span>
          </a>
          <nav className="flex items-center gap-6 text-base text-foreground-secondary">
            <a href="/about" className="hover:text-foreground transition-colors">About</a>
          </nav>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6">
        <PollHeader
          shareUrl={shareUrl}
          responseCount={responses.length}
          poll={poll}
          isCreator={isCreator}
          onEditClick={() => setShowEditPoll(true)}
          onDeleteClick={() => setShowDeletePoll(true)}
          onScheduleClick={() => {
            setHoverSlot(null)
            setSchedulingError(null)
            setSaveNotice(null)
            setSchedulingMode(true)
          }}
          onUnscheduleClick={!isOpen ? handleUnschedule : undefined}
          schedulingMode={schedulingMode}
          submitted={submitted}
          responseRkey={responseRkey}
          onEditResponse={handleStartEdit}
          onDeleteResponse={handleDeleteResponse}
          showCalendarConnect={showResponseControls && !calendarConnected && isGoogleConfigured()}
          onConnectGoogleCalendar={() => connectGoogleCalendar()}
          connectingCalendar={connectingCalendar}
        />

        {emailWarning && (
          <p role="alert" className="rounded-lg bg-warning-muted border border-warning-border px-4 py-3 text-warning">
            {emailWarning}
          </p>
        )}

        {/* Best-effort calendar-cleanup notice (replaces a raw alert) */}
        {calendarCleanupWarning && (
          <div className="rounded-lg bg-warning-muted border border-warning-border px-4 py-3 text-warning flex items-start justify-between gap-3">
            <span className="text-sm">{calendarCleanupWarning}</span>
            <button
              type="button"
              onClick={() => setCalendarCleanupWarning(null)}
              className="text-sm font-medium text-warning hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Finalized result card */}
        {poll.finalTime && (
          <div className="rounded-sm bg-success-muted border border-success-border p-6 sm:p-8 space-y-4">
            <div className="flex items-center gap-2 text-success">
              <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
                <path d="M3 8.5L6.5 12L13 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              <span className="text-sm font-semibold uppercase tracking-wide">Scheduled</span>
            </div>

            <p className="text-xl sm:text-2xl font-medium text-success">
              {new Date(poll.finalTime).toLocaleString(undefined, {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })}
              {poll.finalDuration && <span className="text-foreground-secondary text-lg ml-2">({poll.finalDuration} min)</span>}
            </p>

            {/* Join, directly under the time. It is the one line someone opens
                this page to find five minutes before the call, so it sits above
                the calendar row rather than among secondary controls.
                Confirmed Green, not Gather Teal: teal inside this green card
                would put two brand voices in one component. */}
            {poll.meetingUrl && !editingMeetingUrl && (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <a
                  href={poll.meetingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group inline-flex items-baseline gap-2 text-lg font-semibold text-success hover:underline no-underline"
                >
                  <span className="underline underline-offset-4 decoration-2">Join the call</span>
                  {/* The host alone, because a Zoom link carrying a passcode
                      query string is unreadable; the anchor keeps all of it.
                      Explicitly not underlined — inside the anchor it would
                      inherit one and read as a second, competing link. */}
                  <span className="text-sm font-normal text-foreground-secondary no-underline break-all">
                    {hostOf(poll.meetingUrl)}
                  </span>
                </a>
                {isCreator && (
                  <button
                    onClick={openMeetingLinkEditor}
                    className="text-sm text-foreground-secondary hover:text-foreground underline underline-offset-2 transition-colors"
                  >
                    Edit
                  </button>
                )}
              </div>
            )}

            {isCreator && !poll.meetingUrl && !editingMeetingUrl && (
              <button
                onClick={openMeetingLinkEditor}
                className="text-sm font-medium text-success hover:decoration-2 underline underline-offset-2 transition-colors"
              >
                Add a meeting link
              </button>
            )}

            {isCreator && editingMeetingUrl && (
              <div className="space-y-3 max-w-md">
                <MeetingLinkField
                  value={meetingUrlDraft}
                  onChange={setMeetingUrlDraft}
                  suggestion={jitsiSuggestionFor(rkey)}
                  error={meetingUrlError}
                  disabled={meetingUrlSaving}
                  autoFocus
                />
                <div className="flex items-center gap-3">
                  <Button
                    size="sm"
                    onClick={handleSaveMeetingLink}
                    disabled={meetingUrlSaving}
                    className="bg-success text-primary-foreground hover:bg-success"
                  >
                    {meetingUrlSaving ? 'Saving…' : 'Save link'}
                  </Button>
                  <button
                    onClick={() => { setEditingMeetingUrl(false); setMeetingUrlError(null) }}
                    disabled={meetingUrlSaving}
                    className="text-sm text-foreground-secondary hover:text-foreground transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
                <p className="text-sm text-foreground-secondary">
                  Everyone who answered gets an updated invite. The time does not change.
                </p>
              </div>
            )}

            {googleEventLink && (
              <p className="text-sm text-primary">
                Added to {googleEventLink.calendarSummary} —{' '}
                <a href={googleEventLink.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                  view event
                </a>
              </p>
            )}
            {calendarInsertError && (
              <div className="text-sm text-red-700 flex items-center gap-2">
                <span>Couldn't add to calendar — schedule still confirmed.</span>
                <button
                  onClick={retryCalendarInsert}
                  disabled={retryingCalendar}
                  className="underline underline-offset-2 hover:text-red-900 disabled:opacity-60 disabled:no-underline"
                >
                  {retryingCalendar ? 'Retrying…' : 'Retry'}
                </button>
              </div>
            )}

          </div>
        )}

        {/* Creator: link the poll to a community, then publish it to that
            community's dashboard feed. The feed row appears once a community is
            set (#138 selector merged with the #5 sub-project F publish control). */}
        {isOpen && isCreator && (communities.length > 0 || poll.community) && (
          <div className="rounded-sm border border-border bg-background p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-foreground">Community</p>
                <p className="text-sm text-muted-foreground">Choose the community this poll belongs to.</p>
              </div>
              <Select
                value={poll.community || '__none__'}
                onValueChange={v => handleSetCommunity(v === '__none__' ? '' : v)}
                disabled={savingCommunity}
              >
                <SelectTrigger aria-label="Community" className="w-full sm:w-[220px] border-input bg-card text-foreground">
                  <SelectValue placeholder="None" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">None</SelectItem>
                  {communities.map(c => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {communityError && <p className="text-sm text-destructive">{communityError}</p>}

            {poll.community && (
              <div className="flex items-center justify-between gap-4 flex-wrap border-t border-border pt-4">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-foreground">Community feed</p>
                  <p className="text-sm text-muted-foreground">
                    {feedIsPublished
                      ? `Showing on the ${communityName} dashboard so members find it without opening chat.`
                      : `Publish to the ${communityName} dashboard so members find it without opening chat.`}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handlePublishToCommunityFeed(!feedIsPublished)}
                  disabled={publishingToFeed}
                  className="border-primary text-primary hover:bg-accent shrink-0"
                >
                  {publishingToFeed ? 'Saving…' : feedIsPublished ? 'Unpublish' : 'Publish to community feed'}
                </Button>
              </div>
            )}
            {feedError && <p className="text-sm text-destructive">{feedError}</p>}
          </div>
        )}

        {/* Grid toggle for finalized polls */}
        {poll.finalTime && (
          <button
            onClick={() => setShowBreakdown(v => !v)}
            className="flex items-center gap-2 text-sm font-medium text-foreground-secondary hover:text-foreground py-3"
          >
            <svg className={`w-4 h-4 transition-transform ${showBreakdown ? 'rotate-90' : ''}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 4l4 4-4 4"/>
            </svg>
            {showBreakdown ? 'Hide' : 'See'} availability breakdown ({responses.length} {responses.length === 1 ? 'response' : 'responses'})
          </button>
        )}

        {(!poll.finalTime || showBreakdown) && (
        <div className={`grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_13rem] gap-6${poll.finalTime ? ' opacity-80' : ''}`}>
          {/* Main grid area */}
          <div className="min-w-0 space-y-4">
            {/* Info bar — identity, coaching, calendar */}
            {showResponseControls && (
              <div className="space-y-2">
                {/* Identity line */}
                {session?.did && (
                  <p className="text-sm text-muted-foreground">
                    Signed in as <span className="text-foreground font-medium">@{session.handle}</span>
                  </p>
                )}

                {/* Keep the legend in place so painting never moves the grid. */}
                <p className="text-base text-foreground-secondary flex items-center gap-2">
                  <span className="avails-mine-key inline-block w-5 h-5 rounded bg-card shrink-0" />
                  <span>
                    {editing ? 'Tap or drag to change times. To withdraw your response, cancel and choose Delete.' : session?.did
                      ? 'Tap or drag on the grid to mark times you\u2019re available'
                      : 'Tap or drag to mark your availability, then save to share with the group'
                    }
                  </span>
                </p>

                {calendarConnected && (
                  <p className="text-sm text-primary">
                    Calendar connected — busy times are hatched
                  </p>
                )}
              </div>
            )}

            {converted.times.some(time => time.length > 5) && (
              <p className="text-sm text-foreground-secondary">② marks the second occurrence of a time when clocks turn back.</p>
            )}
            {!converted.times.length ? (
              <p role="alert">This poll has no available time slots. Ask the organizer to check the dates and time range.</p>
            ) : schedulingMode ? (
              <SchedulingGrid
                page={datePage}
                setPage={setDatePage}
                dates={gridProps.dates}
                times={gridProps.times}
                validSlots={gridProps.validSlots}
                slotMinutes={gridProps.slotMinutes}
                responses={viewerResponses}
                calendarEvents={calendarEvents}
                focusedName={focusedName}
                onSelect={setSchedulingSlots}
                onCancel={() => { setSchedulingMode(false); setSchedulingSlots([]) }}
                onConfirm={handleScheduleConfirm}
                confirmDisabled={schedulingSlots.length === 0}
                confirmLoading={schedulingLoading}
                error={schedulingError}
                googleConnected={!!googleToken}
                writableCalendars={writableCalendars}
                chosenCalendarId={chosenCalendarId}
                onChooseCalendar={setChosenCalendarId}
                onConnectGoogle={() => connectGoogleCalendar({ forEvent: true })}
                meetingUrl={meetingUrlDraft}
                onMeetingUrlChange={setMeetingUrlDraft}
                jitsiSuggestion={jitsiSuggestionFor(rkey)}
              />
            ) : (
              <AvailGrid
                {...gridProps}
                mySlots={mySlots}
                myResponseRkey={responseRkey}
                onSlotsChange={changeSlots}
                readOnly={readOnly(isOpen, submitted, editing)}
                onHoverSlot={setHoverSlot}
              />
            )}


          </div>

          {/* Sidebar */}
          <aside className="space-y-4">
            <div className={saveNotice
              ? `avails-save-bar fixed inset-x-0 bottom-0 z-50 flex items-center justify-between gap-2 border-t px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:static lg:flex-wrap lg:rounded-sm lg:border lg:px-3 ${saveNotice.warning
                ? 'border-warning-border bg-warning-muted text-warning'
                : 'border-success-border bg-success-muted text-success'}`
              : 'sr-only'}>
              <div role="status" aria-atomic="true" className="font-medium empty:sr-only">
                {saveNotice && !saveNotice.warning && <span>{saveNotice.text}</span>}
              </div>
              {saveNotice?.warning && <span role="alert">{saveNotice.text}</span>}
              {saveNotice && <Button variant="ghost" onClick={() => setSaveNotice(null)}>Dismiss</Button>}
            </div>
            {/* Save card — desktop only (mobile gets sticky bar below) */}
            {showResponseControls && (editing || mySlots.size > 0) && (
              <div className="hidden lg:block rounded-sm bg-primary p-4 text-primary-foreground space-y-3">
                <p className="text-sm font-medium">{mySlots.size} slot{mySlots.size !== 1 ? 's' : ''} selected</p>
                <Button
                  onClick={handleSave}
                  disabled={submitting || !mySlots.size}
                  className="w-full py-2.5 bg-card text-primary font-semibold text-base hover:bg-card/90"
                >
                  {submitting ? 'Saving...' : editing ? 'Save changes' : 'Save availability'}
                </Button>
                {editing && (
                  <button
                    onClick={cancelEdit}
                    disabled={submitting}
                    className="w-full text-sm text-primary-foreground hover:underline underline-offset-2"
                  >
                    Cancel
                  </button>
                )}
                {submitError && !showGuestModal && <p className="text-sm text-primary-foreground">{submitError}</p>}
              </div>
            )}

            <ResponsePanel
              responses={gridResponses}
              focusedName={focusedName}
              pinned={pinnedName}
              setPinned={setPinnedName}
              onFocus={setFocusedName}
              hoverSlot={hoverSlot}
              hiddenUntilSubmit={hideOthers}
            />
          </aside>
        </div>
        )}
      </main>

      {showEditPoll && (
        <EditPollDialog
          open={showEditPoll}
          onOpenChange={setShowEditPoll}
          poll={poll}
          did={did}
          rkey={rkey}
          onSaved={fetchData}
        />
      )}

      <DeletePollDialog
        open={showDeletePoll}
        onOpenChange={setShowDeletePoll}
        did={did}
        rkey={rkey}
      />

      <DeleteResponseDialog
        open={showDeleteResponse}
        onOpenChange={setShowDeleteResponse}
        onConfirm={confirmDeleteResponse}
      />

      <UnscheduleDialog
        open={showUnschedule}
        onOpenChange={setShowUnschedule}
        onConfirm={confirmUnschedule}
        hasGoogleEvent={!!poll?.googleEventId && !!poll?.googleCalendarId}
      />

      <GuestModal
        open={showGuestModal}
        onOpenChange={open => {
          if (submitting) return
          setSubmitError(null)
          setShowGuestModal(open)
        }}
        error={submitError}
        onSubmit={doSubmit}
        submitting={submitting}
      />

      {/* Mobile sticky save bar */}
      {showResponseControls && (editing || mySlots.size > 0) && (
        <div className="avails-save-bar fixed bottom-0 left-0 right-0 z-50 lg:hidden bg-primary px-4 py-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-medium text-primary-foreground">
              {mySlots.size} slot{mySlots.size !== 1 ? 's' : ''} selected
            </p>
            <div className="flex items-center gap-2">
              {editing && (
                <Button variant="ghost" size="sm" onClick={cancelEdit} disabled={submitting}
                  className="text-primary-foreground hover:underline hover:bg-card/10">
                  Cancel
                </Button>
              )}
              <Button
                onClick={handleSave}
                disabled={submitting || !mySlots.size}
                className="bg-card text-primary font-semibold hover:bg-card/90"
              >
                {submitting ? 'Saving...' : editing ? 'Save changes' : 'Save'}
              </Button>
            </div>
          </div>
          {submitError && !showGuestModal && <p className="text-sm text-primary-foreground mt-1">{submitError}</p>}
        </div>
      )}
    </div>
  )
}

function readOnly(isOpen, submitted, editing) {
  if (!isOpen) return true
  if (editing) return false
  if (submitted) return true
  return false
}
