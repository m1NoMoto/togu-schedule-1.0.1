// Never infer a campus or wing from the digits alone.
export function campusRoom(room: string) {
  const code = room
    .trim()
    .toLowerCase()
    .replace(/^ауд(?:итория)?\.?\s*/u, '')
    .replace(/^(\d{3})\s+([лпц])/u, '$1$2')
  return /^[1-6]\d{2}[лпц][а-я]{0,2}$/u.test(code) ? code : undefined
}

export function lessonDestination(lesson: {
  isOnline?: boolean
  overrideStatus?: string
  room: string
  overrideNewRoomCode?: string
  building?: string
}) {
  if (lesson.isOnline || lesson.overrideStatus === 'cancelled') return
  if (lesson.overrideStatus === 'rescheduled' && lesson.overrideNewRoomCode?.trim())
    return campusRoom(lesson.overrideNewRoomCode)
  if (lesson.building) {
    const address = /Тихоокеанская,?\s*(\d+(?:[а-я]|[/-]\d+)?)/iu.exec(lesson.building)
    if (address ? address[1] !== '136' : !/главный корпус/iu.test(lesson.building)) return
  }
  return campusRoom(lesson.room)
}
