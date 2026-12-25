import { fireEvent, screen } from '@testing-library/react'

export async function selectCharacter(label: string, name: string) {
  const scroll = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView ??= () => {}
  try {
    fireEvent.click(screen.getByLabelText(label))
    const option = await screen.findByRole('option', {name})
    fireEvent.keyDown(option, {key: 'Enter'})
  } finally {
    Element.prototype.scrollIntoView = scroll
  }
}
