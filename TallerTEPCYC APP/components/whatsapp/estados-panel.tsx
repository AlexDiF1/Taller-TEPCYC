'use client'

import { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ImagePlus,
  Loader2,
  Send,
  CalendarClock,
  Trash2,
  X,
  Palette,
  Video,
  Clock,
  CheckCircle2,
  TriangleAlert,
  Repeat,
  Power,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatDate } from '@/lib/business'
import { compressImage } from '@/lib/image'
import {
  blobToDataUrl,
  waCreateEstado,
  waCreatePlan,
  waDeleteEstado,
  waDeletePlan,
  waSetPlanActive,
  waUpdatePlan,
  type EstadoPlan,
  type EstadoProgramado,
} from '@/lib/wa'
import { cn } from '@/lib/utils'

const COLORS = ['#101014', '#7f1d1d', '#14532d', '#1e3a8a', '#3b0764', '#78350f']
const MAX_VIDEO_BYTES = 12 * 1024 * 1024
// Lunes primero: es como se lee la semana en el taller.
/** Fecha local de hoy en AAAA-MM-DD (el plan «cada N días» cuenta desde ahí). */
function todayLocal() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const WEEK = [
  { day: 1, label: 'Lun' },
  { day: 2, label: 'Mar' },
  { day: 3, label: 'Mié' },
  { day: 4, label: 'Jue' },
  { day: 5, label: 'Vie' },
  { day: 6, label: 'Sáb' },
  { day: 0, label: 'Dom' },
]

interface Media {
  dataUrl: string
  type: 'image' | 'video'
  name: string
  bytes: number
}

export function EstadosPanel({
  estados,
  planes,
  connected,
  onChange,
  onPlanesChange,
}: {
  estados: EstadoProgramado[]
  planes: EstadoPlan[]
  connected: boolean
  onChange: () => void
  onPlanesChange: () => void
}) {
  const [caption, setCaption] = useState('')
  const [media, setMedia] = useState<Media | null>(null)
  const [color, setColor] = useState(COLORS[0])
  const [scheduledAt, setScheduledAt] = useState('')
  const [busy, setBusy] = useState<'now' | 'later' | null>(null)
  const [removing, setRemoving] = useState<number | null>(null)
  const [planDays, setPlanDays] = useState<number[]>([1])
  const [planMode, setPlanMode] = useState<'weekly' | 'interval'>('weekly')
  const [planEvery, setPlanEvery] = useState(2)
  const [planStart, setPlanStart] = useState(todayLocal())
  const [planTime, setPlanTime] = useState('09:00')
  const [planBusy, setPlanBusy] = useState<'save' | null>(null)
  const [planToggling, setPlanToggling] = useState<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  async function pickFile(file: File | undefined) {
    if (!file) return
    try {
      if (file.type.startsWith('video/')) {
        if (!file.type.includes('mp4')) {
          toast.error('El video debe estar en formato MP4.')
          return
        }
        if (file.size > MAX_VIDEO_BYTES) {
          toast.error(`El video pesa ${(file.size / 1024 / 1024).toFixed(1)} MB; el máximo es 12 MB (graba un clip más corto).`)
          return
        }
        setMedia({ dataUrl: await blobToDataUrl(file), type: 'video', name: file.name, bytes: file.size })
      } else {
        const dataUrl = await compressImage(file, { maxSize: 1600, quality: 0.85 })
        setMedia({ dataUrl, type: 'image', name: file.name, bytes: Math.round((dataUrl.length * 3) / 4) })
      }
      toast.success('Archivo listo para el estado.')
    } catch {
      toast.error('No se pudo leer el archivo.')
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function quickSchedule(kind: 'hour' | 'tonight' | 'tomorrow') {
    const date = new Date()
    if (kind === 'hour') date.setHours(date.getHours() + 1, 0, 0, 0)
    if (kind === 'tonight') {
      date.setHours(19, 0, 0, 0)
      // Si ya pasaron las 7 p. m., el «esta noche» real es el de mañana.
      if (date.getTime() <= Date.now()) date.setDate(date.getDate() + 1)
    }
    if (kind === 'tomorrow') {
      date.setDate(date.getDate() + 1)
      date.setHours(9, 0, 0, 0)
    }
    const pad = (n: number) => String(n).padStart(2, '0')
    setScheduledAt(`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`)
  }

  async function submit(mode: 'now' | 'later') {
    if (!caption.trim() && !media) {
      toast.error('Escribe un texto o adjunta una imagen/video.')
      return
    }
    if (mode === 'later' && !scheduledAt) {
      toast.error('Elige la hora de publicación.')
      return
    }
    if (mode === 'later' && new Date(scheduledAt).getTime() <= Date.now()) {
      toast.error('Esa hora ya pasó: elige una futura.')
      return
    }
    if (mode === 'now' && !connected) {
      toast.error('WhatsApp no está conectado: no se puede publicar el estado.')
      return
    }

    setBusy(mode)
    try {
      await waCreateEstado({
        text: caption.trim(),
        caption: caption.trim(),
        mediaDataUrl: media?.dataUrl,
        mediaType: media?.type,
        backgroundColor: media ? undefined : color,
        scheduledAt: mode === 'later' ? new Date(scheduledAt).toISOString() : undefined,
      })
      toast.success(
        mode === 'now'
          ? 'Estado publicado en WhatsApp.'
          : `Estado programado para ${formatDate(new Date(scheduledAt).toISOString(), true)}.`,
      )
      setCaption('')
      setMedia(null)
      setScheduledAt('')
      onChange()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo publicar el estado.')
    } finally {
      setBusy(null)
    }
  }

  async function remove(estado: EstadoProgramado) {
    setRemoving(estado.id)
    try {
      await waDeleteEstado(estado.id)
      toast.success('Estado eliminado.')
      onChange()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo eliminar.')
    } finally {
      setRemoving(null)
    }
  }

  function toggleDay(day: number) {
    setPlanDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort()))
  }

  async function savePlan() {
    if (!caption.trim() && !media) {
      toast.error('Escribe un texto o adjunta una imagen/video para el estado automático.')
      return
    }
    const interval = planMode === 'interval'
    if (!interval && !planDays.length) {
      toast.error('Elige al menos un día de la semana.')
      return
    }
    if (interval && (!Number.isInteger(planEvery) || planEvery < 2 || planEvery > 30)) {
      toast.error('La frecuencia debe ser cada 2 a 30 días.')
      return
    }
    if (interval && !/^\d{4}-\d{2}-\d{2}$/.test(planStart)) {
      toast.error('Elige la fecha en la que empieza el automático.')
      return
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(planTime)) {
      toast.error('Elige una hora válida.')
      return
    }
    setPlanBusy('save')
    try {
      await waCreatePlan({
        text: caption.trim(),
        caption: caption.trim(),
        mediaDataUrl: media?.dataUrl,
        mediaType: media?.type,
        backgroundColor: media ? undefined : color,
        days: planMode === 'interval' ? [] : planDays,
        everyDays: planMode === 'interval' ? planEvery : 1,
        anchorDate: planMode === 'interval' ? planStart : undefined,
        time: planTime,
      })
      toast.success('Estado automático guardado.')
      setCaption('')
      setMedia(null)
      onPlanesChange()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo guardar el automático.')
    } finally {
      setPlanBusy(null)
    }
  }

  async function applyTimeToAll() {
    if (!planes.length) return
    setPlanToggling(-1)
    try {
      await Promise.all(planes.map((plan) => waUpdatePlan(plan.id, { time: planTime })))
      toast.success(`Todos los automáticos quedaron a las ${planTime}.`)
      onPlanesChange()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo cambiar la hora.')
    } finally {
      setPlanToggling(null)
    }
  }

  async function togglePlan(plan: EstadoPlan) {
    setPlanToggling(plan.id)
    try {
      await waSetPlanActive(plan.id, !plan.active)
      onPlanesChange()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo cambiar el automático.')
    } finally {
      setPlanToggling(null)
    }
  }

  async function removePlan(plan: EstadoPlan) {
    setPlanToggling(plan.id)
    try {
      await waDeletePlan(plan.id)
      toast.success('Automático eliminado.')
      onPlanesChange()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo eliminar.')
    } finally {
      setPlanToggling(null)
    }
  }

  const pendientes = estados.filter((e) => e.status === 'pendiente').length

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-3xl border border-border bg-card p-4 md:p-5">
        <header className="flex items-center gap-2">
          <span className="grid size-9 place-items-center rounded-xl bg-status-waiting/12 text-status-waiting">
            <ImagePlus className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-[16px] font-extrabold tracking-tight">Nuevo estado</h2>
            <p className="text-xs text-muted-foreground">Imagen o video con texto, o solo texto con color de fondo.</p>
          </div>
        </header>

        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="estado-caption" className="text-xs text-muted-foreground">
              Texto del estado
            </Label>
            <Textarea
              id="estado-caption"
              value={caption}
              onChange={(e) => setCaption(e.target.value.slice(0, 700))}
              rows={3}
              placeholder="Ej. ¡Llegaron controles de PS5 nuevos! 🎮"
              className="min-h-20 rounded-xl bg-surface text-base"
            />
            <p className="text-right text-[11px] text-muted-foreground">{caption.length}/700</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4"
              onChange={(e) => pickFile(e.target.files?.[0])}
              className="hidden"
              id="estado-media"
            />
            <Button
              type="button"
              variant="secondary"
              className="h-10 rounded-xl"
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlus className="size-4" aria-hidden="true" />
              {media ? 'Cambiar archivo' : 'Adjuntar imagen o video'}
            </Button>
            {media && (
              <>
                <span className="flex items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-xs text-muted-foreground">
                  {media.type === 'video' ? <Video className="size-3.5" /> : <ImagePlus className="size-3.5" />}
                  {media.name} · {(media.bytes / 1024).toFixed(0)} KB
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-lg text-muted-foreground hover:text-destructive"
                  onClick={() => setMedia(null)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                  Quitar
                </Button>
              </>
            )}
          </div>

          {media && (
            <div className="overflow-hidden rounded-xl border border-border bg-surface p-2">
              {media.type === 'video' ? (
                /* eslint-disable-next-line jsx-a11y/media-has-caption */
                <video src={media.dataUrl} controls className="max-h-64 w-full rounded-lg" />
              ) : (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={media.dataUrl} alt="Vista previa del estado" className="max-h-64 w-full rounded-lg object-contain" />
              )}
            </div>
          )}

          {!media && (
            <div className="flex flex-col gap-1.5">
              <Label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Palette className="size-3.5" aria-hidden="true" />
                Color de fondo (solo para texto)
              </Label>
              <div className="flex items-center gap-2">
                {COLORS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setColor(value)}
                    aria-label={`Color ${value}`}
                    aria-pressed={color === value}
                    style={{ backgroundColor: value }}
                    className={cn(
                      'size-8 rounded-lg border transition-[border-color,box-shadow,scale]',
                      color === value ? 'border-primary ring-2 ring-primary/50' : 'border-border hover:scale-105',
                    )}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="mt-1 flex flex-col gap-3 rounded-xl border border-border bg-surface p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-52 flex-1 flex-col gap-1.5">
                <Label htmlFor="estado-when" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CalendarClock className="size-3.5" aria-hidden="true" />
                  Programar publicación
                </Label>
                <Input
                  id="estado-when"
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="h-10 rounded-xl bg-background/60 text-base"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                className="h-10 rounded-xl"
                onClick={() => quickSchedule('hour')}
              >
                +1 hora
              </Button>
              <Button type="button" variant="outline" className="h-10 rounded-xl" onClick={() => quickSchedule('tonight')}>
                Hoy 7 pm
              </Button>
              <Button type="button" variant="outline" className="h-10 rounded-xl" onClick={() => quickSchedule('tomorrow')}>
                Mañana 9 am
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Puedes dejar programados varios estados al día (3 a 5 funcionan bien para no saturar a los clientes).
            </p>
          </div>

          <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-3">
            <div>
              <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Repeat className="size-3.5" aria-hidden="true" />
                Repetir todas las semanas
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {planMode === 'weekly'
                  ? 'Se publica cada día marcado a esa hora (hora de Colombia), con el texto y el archivo de arriba.'
                  : 'Se publica cada N días contando desde la fecha de inicio (hora de Colombia). «Día sí y día no» = cada 2 días.'}
              </p>
            </div>
            <div className="flex gap-1.5" role="group" aria-label="Frecuencia del automático">
              {(['weekly', 'interval'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setPlanMode(mode)}
                  aria-pressed={planMode === mode}
                  className={cn(
                    'h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                    planMode === mode
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background/60 text-muted-foreground hover:border-primary/50',
                  )}
                >
                  {mode === 'weekly' ? 'Todas las semanas' : 'Cada N días'}
                </button>
              ))}
            </div>
            {planMode === 'weekly' ? (
            <div className="flex flex-wrap gap-1.5">
              {WEEK.map(({ day, label }) => {
                const on = planDays.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggleDay(day)}
                    aria-pressed={on}
                    className={cn(
                      'h-9 min-w-11 rounded-lg border px-2 text-xs font-medium transition-colors',
                      on
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-background/60 text-muted-foreground hover:border-primary/50',
                    )}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-[11px] text-muted-foreground" htmlFor="plan-every">
                  Cada
                </label>
                <Input
                  id="plan-every"
                  type="number"
                  min={2}
                  max={30}
                  value={planEvery}
                  onChange={(e) => setPlanEvery(Number(e.target.value))}
                  aria-label="Publicar cada cuántos días"
                  className="h-10 w-20 rounded-xl bg-background/60 text-base"
                />
                <span className="text-[11px] text-muted-foreground">días, desde</span>
                <Input
                  type="date"
                  value={planStart}
                  onChange={(e) => setPlanStart(e.target.value)}
                  aria-label="Fecha de inicio del automático"
                  className="h-10 w-40 rounded-xl bg-background/60 text-base"
                />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="time"
                value={planTime}
                onChange={(e) => setPlanTime(e.target.value)}
                aria-label="Hora del estado automático"
                className="h-10 w-32 rounded-xl bg-background/60 text-base"
              />
              <Button
                type="button"
                variant="outline"
                className="h-10 rounded-xl"
                disabled={planBusy !== null}
                onClick={() => void savePlan()}
              >
                {planBusy ? <Loader2 className="size-4 animate-spin" /> : <Repeat className="size-4" />}
                {planBusy ? 'Guardando…' : 'Guardar automático'}
              </Button>
              {planes.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 rounded-xl text-xs"
                  disabled={planToggling === -1}
                  onClick={() => void applyTimeToAll()}
                >
                  {planToggling === -1 ? <Loader2 className="size-4 animate-spin" /> : <Clock className="size-4" />}
                  Aplicar esta hora a los {planes.length}
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="button"
              className="h-11 flex-1 rounded-xl text-sm font-semibold"
              disabled={busy !== null || !connected}
              onClick={() => submit('now')}
            >
              {busy === 'now' ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              {busy === 'now' ? 'Publicando…' : 'Publicar ahora'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="h-11 flex-1 rounded-xl text-sm font-semibold"
              disabled={busy !== null}
              onClick={() => submit('later')}
            >
              {busy === 'later' ? <Loader2 className="size-4 animate-spin" /> : <CalendarClock className="size-4" />}
              {busy === 'later' ? 'Programando…' : 'Programar estado'}
            </Button>
          </div>
          {!connected && (
            <p className="rounded-lg border border-status-review/30 bg-status-review/10 px-3 py-2 text-[11px] text-status-review">
              WhatsApp está desconectado: puedes programar estados, pero no publicarlos hasta vincular la sesión.
            </p>
          )}
        </div>
      </section>

      <aside className="flex flex-col gap-3 rounded-3xl border border-border bg-card p-4">
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-[16px] font-extrabold tracking-tight">Estados</h2>
          </div>
          {pendientes > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
              {pendientes} programados
            </span>
          )}
        </header>

        {planes.length > 0 && (
          <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-2.5">
            <div className="flex items-center gap-1.5">
              <Repeat className="size-3.5 text-primary" aria-hidden="true" />
              <h3 className="text-xs font-semibold">Automáticos</h3>
            </div>
            <ul className="flex flex-col gap-2">
              {planes.map((plan) => (
                <li key={plan.id} className="flex items-start gap-2 rounded-lg border border-border bg-card/60 p-2">
                  {plan.mediaUrl && (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={plan.mediaUrl} alt="" className="size-11 shrink-0 rounded object-cover" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-xs">
                      {plan.caption || plan.text || (
                        <span className="text-muted-foreground">Solo imagen, sin texto</span>
                      )}
                    </p>
                    <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                      {plan.everyDays && plan.everyDays > 1
                        ? `Cada ${plan.everyDays} días desde ${plan.anchorDate}`
                        : WEEK.filter((w) => plan.days.includes(w.day))
                            .map((w) => w.label)
                            .join(', ')}{' '}
                      · {plan.time}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {plan.active
                        ? plan.lastFiredDate
                          ? `Último envío ${plan.lastFiredDate}`
                          : 'Sin envíos todavía'
                        : 'En pausa'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void togglePlan(plan)}
                    disabled={planToggling === plan.id}
                    aria-label={plan.active ? `Pausar automático ${plan.id}` : `Activar automático ${plan.id}`}
                    className={cn(
                      'grid size-7 shrink-0 place-items-center rounded-lg transition-colors',
                      plan.active
                        ? 'text-status-done hover:bg-status-done/10'
                        : 'text-muted-foreground hover:bg-muted',
                    )}
                  >
                    {planToggling === plan.id ? <Loader2 className="size-3.5 animate-spin" /> : <Power className="size-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void removePlan(plan)}
                    disabled={planToggling === plan.id}
                    aria-label={`Eliminar automático ${plan.id}`}
                    className="grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="max-h-[62vh] overflow-y-auto">
          {estados.length === 0 ? (
            <p className="px-1 py-8 text-center text-xs text-muted-foreground">
              Todavía no has publicado ni programado estados.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {estados.map((estado) => (
                <li key={estado.id} className="rounded-xl border border-border bg-surface p-3">
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide',
                        estado.status === 'publicado' && 'bg-status-done/12 text-status-done',
                        estado.status === 'pendiente' && 'bg-status-review/12 text-status-review',
                        estado.status === 'error' && 'bg-destructive/12 text-destructive',
                      )}
                    >
                      {estado.status === 'publicado' ? (
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                      ) : estado.status === 'error' ? (
                        <TriangleAlert className="size-3" aria-hidden="true" />
                      ) : (
                        <Clock className="size-3" aria-hidden="true" />
                      )}
                      {estado.status}
                    </span>
                    <button
                      type="button"
                      onClick={() => remove(estado)}
                      disabled={removing === estado.id}
                      aria-label={`Eliminar estado ${estado.id}`}
                      className="grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                    >
                      {removing === estado.id ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                    </button>
                  </div>

                  <div className="mt-2 flex gap-2">
                    {estado.mediaUrl && estado.mediaType === 'image' && (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img src={estado.mediaUrl} alt="" className="size-14 shrink-0 rounded-lg object-cover" />
                    )}
                    {estado.mediaUrl && estado.mediaType === 'video' && (
                      <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                        <Video className="size-5" aria-hidden="true" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="line-clamp-3 text-sm">{estado.caption || estado.text || '—'}</p>
                      <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                        {estado.status === 'publicado' && estado.sentAt
                          ? `Publicado ${formatDate(estado.sentAt, true)}`
                          : estado.scheduledAt
                            ? `Programado ${formatDate(estado.scheduledAt, true)}`
                            : `Creado ${formatDate(estado.createdAt, true)}`}
                      </p>
                      {estado.error && <p className="mt-1 text-[10px] text-destructive">{estado.error}</p>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  )
}
