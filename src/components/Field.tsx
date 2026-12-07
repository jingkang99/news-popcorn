/**
 * Controlled input: label + inset pill input + error slot.
 * Errors reserve height so the layout never jumps while typing.
 */
import { useId, type InputHTMLAttributes } from 'react';

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string | null;
}

export function Field({ label, error, className = '', ...rest }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-sm font-medium text-[var(--neu-label)]">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        className={`neu-input ${className}`}
        {...rest}
      />
      <p
        className={`mt-1 min-h-4 px-4 text-xs ${error ? 'text-red-600' : 'text-transparent'}`}
        aria-live="polite"
      >
        {error ?? ' '}
      </p>
    </div>
  );
}
