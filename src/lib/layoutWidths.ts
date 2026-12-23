// Where the layout changes shape. The stylesheets carry the same numbers.

/** One column: the room list or the room, with a back arrow. Up to half an
 *  iPad's screen, where two columns leave the chat too narrow to read. */
export const ONE_COLUMN_QUERY = '(max-width: 700px)'

/** One column, but wide enough that the room list can float over the open room
 *  rather than replace it. */
export const ROOM_LIST_FLOATS_QUERY = '(min-width: 561px) and (max-width: 700px)'

/** Room for the side panel beside the chat. Narrower, it floats over it. */
export const PANEL_BESIDE_QUERY = '(min-width: 1100px)'

/** A tablet with room for one column beside the chat, not two (an iPad mini on
 *  its side): the room list and the side panel take turns. */
export const ONE_SIDE_QUERY = '(pointer: coarse) and (min-width: 1100px) and (max-width: 1279.98px)'

/** The rooms are one scrolling row rather than a grid: one column, or a window
 *  too short for the grid to leave the agents any space (an iPad mini on its
 *  side is 744 tall). */
export const ROOMS_IN_A_ROW_QUERY = '(max-width: 700px), (max-height: 800px)'
