import { token } from "../../lib/oauth.js";
export const onRequestPost = ({ request, env }) => token(request, env);
