import { authorize } from "../../lib/oauth.js";
export const onRequestGet = ({ request, env }) => authorize(request, env);
export const onRequestPost = onRequestGet;
