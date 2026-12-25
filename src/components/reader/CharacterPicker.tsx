import * as Select from '@radix-ui/react-select'
import { Check, ChevronDown, Users } from 'lucide-react'
import { useRef, useState, type CSSProperties, type SyntheticEvent } from 'react'

// A portalled option still bubbles through the React reader, where taps
// normally dismiss the sidebar or turn the page. Keep Radix defaults intact.
function keepInPicker(event: SyntheticEvent) {
  event.stopPropagation()
}

const pickerEvents = {
  onClick: keepInPicker,
  onDoubleClick: keepInPicker,
  onTouchStart: keepInPicker,
  onTouchMove: keepInPicker,
  onTouchEnd: keepInPicker,
  onKeyDown: keepInPicker,
}

type Props = {
  label: string
  names: string[]
  value: string
  onChange: (name: string) => void
  emptyLabel?: string
  heading?: boolean
}

export function CharacterPicker({ label, names, value, onChange, emptyLabel, heading }: Props) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [palette, setPalette] = useState<CSSProperties>({})
  // Portal past the scrolling sidebar while keeping the book's own theme.
  function syncPalette(open: boolean) {
    if (!open || !trigger.current) return
    const style = getComputedStyle(trigger.current)
    setPalette(Object.fromEntries(['--bg-elevated', '--text-primary', '--ui-border', '--ui-focus']
      .map(key => [key, style.getPropertyValue(key)])))
  }
  const choices = emptyLabel ? ['', ...names] : names
  return <Select.Root value={String(choices.indexOf(value))} onOpenChange={syncPalette}
    onValueChange={index => onChange(choices[Number(index)])}>
    <Select.Trigger {...pickerEvents} ref={trigger} aria-label={label} disabled={choices.length < 2}
      className={heading ? 'cast-picker' : 'cast-field cast-filter'}>
      {!heading && <Users size={16} aria-hidden/>}
      <span>{value || emptyLabel}</span>
      <Select.Icon asChild><ChevronDown size={17}/></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content position="popper" align="start" sideOffset={6} collisionPadding={10}
        style={palette} className="cast-menu" {...pickerEvents}>
        <Select.Viewport>
          {choices.map((name, index) =>
            <Select.Item className="cast-option" key={name} value={String(index)} textValue={name || emptyLabel}>
              <Select.ItemText>{name || emptyLabel}</Select.ItemText>
              <Select.ItemIndicator><Check size={16}/></Select.ItemIndicator>
            </Select.Item>)}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}
