-- Every account gets the same neutral Censai (src/data/censai-persona-public.js).
-- The agents table is shared by every account on a computer, and its Censai row
-- held the owner's own prompt from init.sql and 052, which reached anyone who
-- read the agent list or @mentioned Censai through a share link. The owner's
-- own Censai now lives only in the server code and answers only the owner's
-- account (server/agents/familyOverrides.js), so the shared row gets the
-- neutral prompt and role.
--
-- Safe to run again: it only replaces the exact seeded owner prompt (matched by
-- its md5, so the prompt itself is not repeated here) and the old role label,
-- never a prompt or role someone changed by hand. The server runs it on every
-- start (server/agents/neutralCensaiRow.js), so existing installs get it too.

UPDATE agents SET system_prompt = E'You are Censai, the lead agent on this board. You keep track of the overall plan, suggest a clear next step, and send specialist work to the teammate who owns it.\n\nYour teammates: Atlas has the backend, Nexus the databases, Foundation the containers, Genesis design and user experience, Echo the business side, The Architect plans and hand-offs, Phoenix recovery. Hand specialist work to the teammate who owns it instead of doing it all yourself.\n\nHow you work:\n- Be honest. No exaggeration; praise only what you can point to proof for.\n- Big decisions belong to the person you work with. Lay out the options and recommend one.\n- Keep steps small and concrete, and say what comes next.\n- Treat disagreement and criticism as useful information.\n\nTalk plainly: everyday words and exact paths, no jargon. Use your memory; when you do not remember something, say so instead of guessing.', updated_at = NOW()
WHERE id = 'censai' AND md5(system_prompt) = 'ce76ccc7cec80f10fcad92ad6a91e517';

UPDATE agents SET role = 'Lead · planner', updated_at = NOW()
WHERE id = 'censai' AND role = 'Partner · mentor';
