import { token } from "../../lib/oauth.js";
export const onRequestPost = ({ request, data: { env } }) => token(request, env);
