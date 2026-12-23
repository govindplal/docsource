// Ids of everything in the library. Posts: x (X), ig (Instagram). Documents: nt (Notion), gd (Google
// Drive), up (uploaded files and pictures), nb (notes), wb (web pages)
export const ID = /^(x|ig|nt|gd|up|nb|wb):[\w-]{1,80}$/;
export const SOURCES = { x: "X", ig: "Instagram", nt: "Notion", gd: "Google Drive", up: "Uploaded", nb: "Note", wb: "Web" };
export const DOCS = ["nt", "gd", "up", "nb", "wb"];
