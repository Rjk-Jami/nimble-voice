export interface Participant {
	id: string;
	name: string;
	avatar: string;
	location: string;
	nativeLanguage: string;
	learningLanguage: string;
	cefrLevel: string;
	isHost?: boolean;
	isSpeaking: boolean;
	isMuted: boolean;
	audioLevel?: number; // 0 to 100
}

export interface ChatMessage {
	id: string;
	sender: string;
	senderId?: string;
	text: string;
	time: string;
	isSystem?: boolean;
	isHost?: boolean;
	isHighlighted?: boolean;
}

export interface VoiceRoom {
	id: string;
	title: string;
	language: string;
	flag: string;
	cefrLevel: "ANY" | "A1" | "A2" | "B1" | "B2" | "C1" | "C2" | "NATIVE";
	levelLabel: string;
	topicTag: string;
	activeSinceMinutes: number;
	maxParticipants: number;
	participants: Participant[];
	hasFreeSeats: boolean;
	isBeginnerFriendly: boolean;
	hasNativeSpeaker: boolean;
	isLive: boolean;
	messages: ChatMessage[];
}

export const LANGUAGES = [
	{ code: "all", name: "All", count: 248, flag: "🌐" },
	{ code: "english", name: "English", count: 142, flag: "🇬🇧" },
	{ code: "spanish", name: "Spanish", count: 38, flag: "🇪🇸" },
	{ code: "french", name: "French", count: 24, flag: "🇫🇷" },
	{ code: "german", name: "German", count: 19, flag: "🇩🇪" },
	{ code: "japanese", name: "Japanese", count: 15, flag: "🇯🇵" },
	{ code: "korean", name: "Korean", count: 12, flag: "🇰🇷" },
	{ code: "chinese", name: "Chinese", count: 11, flag: "🇨🇳" },
	{ code: "arabic", name: "Arabic", count: 9, flag: "🇸🇦" },
	{ code: "russian", name: "Russian", count: 8, flag: "🇷🇺" },
	{ code: "portuguese", name: "Portuguese", count: 7, flag: "🇧🇷" },
	{ code: "italian", name: "Italian", count: 5, flag: "🇮🇹" },
	{ code: "turkish", name: "Turkish", count: 4, flag: "🇹🇷" },
	{ code: "hindi", name: "Hindi", count: 3, flag: "🇮🇳" },
];

export const TOPIC_PROMPTS = [
	{
		category: "Daily Life & Icebreakers",
		icon: "coffee",
		prompts: [
			{
				title: "What is the strangest food you have ever tasted?",
				level: "Any",
				tag: "Culture & Food",
			},
			{
				title:
					"If you had to live in another country for a year, where would you go?",
				level: "A2-B1",
				tag: "Travel",
			},
			{
				title: "Describe your perfect Sunday morning routine.",
				level: "A1-A2",
				tag: "Daily Routines",
			},
		],
	},
	{
		category: "Tech, AI & Future",
		icon: "cpu",
		prompts: [
			{
				title:
					"Will artificial intelligence replace language tutors, or empower them?",
				level: "B2-C1",
				tag: "AI & Future",
			},
			{
				title: "What smartphone app has genuinely changed your life habits?",
				level: "B1-B2",
				tag: "Technology",
			},
			{
				title: "Remote work vs In-office: What is the optimal balance?",
				level: "B1-B2",
				tag: "Work Culture",
			},
		],
	},
	{
		category: "Philosophy & Human Nature",
		icon: "brain",
		prompts: [
			{
				title: "Does learning another language change your personality?",
				level: "B2-C2",
				tag: "Psychology",
			},
			{
				title: "Is it better to specialize in one skill or be a generalist?",
				level: "B2-C1",
				tag: "Philosophy",
			},
			{
				title:
					"What cultural taboo from your country do foreigners often misunderstand?",
				level: "C1-C2",
				tag: "Anthropology",
			},
		],
	},
];
