/**
 * Word timestamps come without punctuation; the transcript text has it. This
 * lines the two up so a caption can stop where a sentence does, instead of
 * running "…tudo né Você…" across the full stop.
 */

const SENTENCE_END = /[.!?…]["')\]]*$/;
/** How far ahead a word may be looked for when the two lists drift apart. */
const SEARCH_AHEAD = 4;

function bare(text: string): string {
	return text
		.toLocaleLowerCase("pt-BR")
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * For each word, whether a sentence ends on it according to `text`. Words the
 * text does not contain (or spells differently) are simply not sentence ends:
 * a missed break only makes a caption longer, a wrong one would split a phrase.
 */
export function sentenceEndFlags({
	words,
	text,
}: {
	words: Array<{ text: string }>;
	text: string;
}): boolean[] {
	const tokens = text.split(/\s+/).filter((token) => bare(token).length > 0);
	const flags = new Array<boolean>(words.length).fill(false);
	let cursor = 0;
	for (let index = 0; index < words.length; index++) {
		const word = bare(words[index].text);
		if (!word) continue;
		for (let ahead = 0; ahead <= SEARCH_AHEAD; ahead++) {
			const token = tokens[cursor + ahead];
			if (token === undefined) break;
			if (bare(token) !== word) continue;
			flags[index] = SENTENCE_END.test(token);
			cursor += ahead + 1;
			break;
		}
	}
	return flags;
}
