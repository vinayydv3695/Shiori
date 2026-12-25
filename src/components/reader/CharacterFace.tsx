import { useState } from 'react'
import { useCharacterPortrait } from '@/lib/characterImageService'

export function CharacterFace({ name, bookTitle, online, src }: {
  name: string
  bookTitle?: string
  online: boolean
  src?: string
}) {
  const {portrait} = useCharacterPortrait(name, undefined, bookTitle, online && !src)
  const [failed, setFailed] = useState<string>()
  const image = online ? src || portrait.imageUrl : null
  const initials = name.split(/\s+/).slice(0,2).map(part => part[0]).join('').toUpperCase()
  return <span className="cast-face" aria-hidden="true">
    {image && image !== failed
      ? <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(image)} />
      : initials}
  </span>
}
