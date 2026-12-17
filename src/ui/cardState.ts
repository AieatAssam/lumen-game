// Two flags shared by the power card and the prompt line, so neither imports the other.
/** True while the power card is on screen: the prompt line hides its movement hints then. */
export const cardShowing = { on: false };
/** True while a line the player must read holds the power card back: the opening line, or a prompt that is not a movement hint. */
export const promptHolds = { on: false };
