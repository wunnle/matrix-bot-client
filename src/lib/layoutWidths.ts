// Where the layout changes shape. The stylesheets carry the same numbers.

/** One column: the room list or the room, with a back arrow. Up to half an
 *  iPad's screen, where two columns leave the chat too narrow to read. */
export const ONE_COLUMN_QUERY = '(max-width: 700px)'

/** One column, but wide enough that the room list can float over the open room
 *  rather than replace it. */
export const ROOM_LIST_FLOATS_QUERY = '(min-width: 561px) and (max-width: 700px)'

/** Room for the side panel beside the chat. Narrower, it floats over it. */
export const PANEL_BESIDE_QUERY = '(min-width: 1100px)'
