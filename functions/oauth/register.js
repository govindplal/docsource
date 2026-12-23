import { register } from "../../lib/oauth.js";
export const onRequestPost = ({ request, env }) => register(request, env);
