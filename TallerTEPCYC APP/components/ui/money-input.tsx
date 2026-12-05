import { Input } from '@/components/ui/input'
import { BUSINESS } from '@/lib/business'
import { cn } from '@/lib/utils'

/**
 * Campo de pesos: guarda solo dígitos (string) y muestra el valor con puntos de miles.
 * Es el único campo de dinero de la app; no copiarlo en cada formulario.
 */
export function MoneyInput({
  id,
  value,
  onChange,
  placeholder = '0',
  maxDigits = 9,
  className,
  'aria-describedby': describedBy,
}: {
  id: string
  value: string
  onChange: (digits: string) => void
  placeholder?: string
  /** Tope de dígitos (9 = hasta $999.999.999). */
  maxDigits?: number
  className?: string
  'aria-describedby'?: string
}) {
  return (
    <div className="relative">
      <span
        className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center font-semibold text-muted-foreground"
        aria-hidden="true"
      >
        $
      </span>
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        value={value ? Number(value).toLocaleString(BUSINESS.locale) : ''}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, maxDigits))}
        aria-describedby={describedBy}
        className={cn('tabular pl-7 font-semibold', className)}
      />
    </div>
  )
}
