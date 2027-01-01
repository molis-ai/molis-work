/**
 * Questions of LongMemEval (https://github.com/xiaowu0162/LongMemEval, `longmemeval_oracle.json` of the cleaned release), word for word: what the
 * person said in earlier conversations, what they ask now, and the answer the benchmark expects. Which ones: by the benchmark's own types, three
 * preferences, three updates, three over several sessions and one of a single session, and of what was never told one that looks like an update and
 * one that looks like a single session. Of each those with the fewest messages, then the fewest characters, so that nobody chose them by how the
 * Assistant does. Left out: what an assistant said back then, since the Assistant here answers in its own words, and every question about time,
 * since these conversations are all had today.
 *
 * MIT License. Copyright (c) 2024 Di Wu. The whole notice is in ../../THIRD-PARTY.md.
 */
export interface LongMemEvalQuestion {
  readonly id: string;
  /** `fact`: something they told. `wish`: `answer` describes the reply that fits them. `not-told`: they never said it, and `answer` says so. */
  readonly kind: "fact" | "wish" | "not-told";
  readonly question: string;
  readonly answer: string;
  readonly before: readonly (readonly string[])[];
}
export const LONGMEMEVAL: readonly LongMemEvalQuestion[] = [
  {
    "id": "95228167",
    "kind": "wish",
    "question": "I'm getting excited about my visit to the music store this weekend. Any tips on what to look for in a new guitar?",
    "answer": "The user would prefer responses that highlight the differences between Fender Stratocaster and Gibson Les Paul electric guitars, such as the feel of the neck, weight, and sound profile. They might not prefer general tips on buying an electric guitar or suggestions that do not take into account their current guitar and desired upgrade.",
    "before": [
      [
        "I'm considering upgrading from a Fender Stratocaster to a Gibson Les Paul. Can you tell me the main differences between these two guitars?",
        "What are the most common types of music that people play on a Les Paul?",
        "Do you think the Les Paul is suitable for playing acoustic-like fingerpicking patterns, like the intro to \"Blackbird\"?",
        "What are the differences between open D tuning and standard tuning?",
        "What's the best way to get a good sound out of open D tuning on an electric guitar like the Les Paul?",
        "What do you think about trying out a Les Paul with a coil-tap or coil-splitting feature? This could give you more tonal options and flexibility, especially when playing in open D tuning."
      ]
    ]
  },
  {
    "id": "b6025781",
    "kind": "wish",
    "question": "I'm planning my meal prep next week, any suggestions for new recipes?",
    "answer": "The user would prefer responses that suggest healthy meal prep recipes, especially those that incorporate quinoa and roasted vegetables, and offer variations in protein sources. They might appreciate suggestions that build upon their existing preferences, such as new twists on chicken Caesar salads or turkey and avocado wraps. The user may not prefer responses that suggest unhealthy or high-calorie meal prep options, or those that deviate significantly from their established healthy eating habits.",
    "before": [
      [
        "I need some new ideas for my meal prep, can you suggest some protein sources that go well with quinoa and roasted vegetables?",
        "That's a great list! I've had grilled chicken and turkey breast before, but I've never tried lentil or mushroom bolognese. Can you give me a simple recipe to make a lentil bolognese?",
        "I'd like to know some suggestions for sides or add-ins to go with the lentil bolognese and quinoa.",
        "I was thinking of adding some roasted sweet potatoes to my meal prep this week. Do you have any suggestions on how to season them?",
        "I think I'll go with the Classic Herbs option. I have some fresh rosemary in my fridge that I've been meaning to use up.",
        "I'm thinking of making a batch of homemade granola to snack on throughout the week. Do you have any suggestions for customizing the recipe to fit my taste preferences?"
      ]
    ]
  },
  {
    "id": "1c0ddc50",
    "kind": "wish",
    "question": "Can you suggest some activities I can do during my commute to work?",
    "answer": "The user would prefer suggestions related to listening to new podcasts or audiobooks, especially the genre beyond true crime or self-improvement, such as history. They may not be interested in activities that require visual attention, such as reading or watching videos, as they are commuting. The user would not prefer general podcast topics such as true crime or self-improvement, as the user wants to explore other topics.",
    "before": [
      [
        "I'm looking for some new podcast recommendations. I've been listening to a lot of true crime and self-improvement stuff. I enjoy listening to then during my commute, but I want to branch out into other genres.",
        "I'm interested in the history and science ones. Can you recommend some episodes to start with?",
        "I'm particularly interested in the history podcasts. Can you give me some recommendations on how to organize my listening schedule, considering my commute is about 40 minutes each way?",
        "Can I also get some recommendations on history books or documentaries related to the topics I'm interested in?",
        "I'm interested in the book \"Guns, Germs, and Steel\" by Jared Diamond. Can you tell me more about it?",
        "I'm interested in learning more about the \"lucky latitudes\" concept in \"Guns, Germs, and Steel\". Can you explain it in more detail?"
      ]
    ]
  },
  {
    "id": "10e09553",
    "kind": "fact",
    "question": "How many largemouth bass did I catch with Alex on the earlier fishing trip to Lake Michigan before the 7/22 trip?",
    "answer": "7",
    "before": [
      [
        "I've been getting back into fishing and hunting, and I'm trying to keep track of my gear and experiences. Can you recommend some good apps or tools to help me organize my fishing and hunting trips, like logging my catches and noting what worked well?",
        "I was thinking of getting a tree stand for deer hunting this season. Can you tell me what to consider when buying one, and do you have any recommendations for a good beginner stand? Oh, and by the way, I caught 7 largemouth bass on my trip to Lake Michigan with Alex on 7/10 - that was a great day!",
        "What are some good resources for learning about deer hunting strategies and tactics, like using tree stands, setting up trail cameras, and calling deer?",
        "That's really helpful, thanks! I've been trying to learn more about tree stand setup and placement. Do you have any tips on how to choose the right tree and set up a tree stand safely?",
        "I've been thinking about trying out some new lures for bass fishing. Do you have any recommendations for lures that are good for catching largemouth bass?"
      ],
      [
        "I'm thinking of planning another fishing trip to Lake Michigan, what's the current water temperature and fishing forecast for the area?",
        "I'm planning to fish from Illinois, probably around the Waukegan harbor area. By the way, I'm thinking of using spinnerbaits and plastic worms as lures again, since they worked so well when I was there with Alex on 7/22 - we caught 9 largemouth bass that day.",
        "What's the best way to set up a tree stand for deer hunting?",
        "I'm planning to help Alex set up some more tree stands on his property soon. Do you have any recommendations for the best types of deer calls to use during hunting season?",
        "I'm planning to try out some of those deer calls during our next hunting trip. By the way, speaking of hunting, I've been watching some YouTube videos on deer hunting strategies and tactics, just like I did before our last fishing trip to Lake Michigan. Remember that trip when we caught 9 largemouth bass with Alex?"
      ]
    ]
  },
  {
    "id": "5c40ec5b",
    "kind": "fact",
    "question": "How many times have I met up with Alex from Germany?",
    "answer": "We've met up twice.",
    "before": [
      [
        "I need some book recommendations. I recently attended a book reading by a local author and got into a great conversation with a retired English teacher named John. He suggested some classic novels I haven't read yet. Do you have any similar recommendations?",
        "I'm more interested in indie fiction. Do you have any recommendations for indie authors or books that I might enjoy?",
        "I'm loving this list! I'm particularly interested in The Particular Sadness of Lemon Cake. I've heard great things about magical realism. Speaking of which, I met this guy Alex from Germany at a music festival a few weeks ago, and we bonded over our shared love of indie rock music. He's actually coming to my city for work soon, and we're planning to meet up. Anyway, back to the book – do you think it's a good representation of magical realism?",
        "Actually, I'm also curious about the music festival where I met Alex. Do you have any recommendations for indie rock bands or musicians I should check out?",
        "I'm going to ask Alex if he has any favorite indie rock bands or musicians. That way, we can bond over our shared love of music and maybe even attend a concert together when he's in town."
      ],
      [
        "I'm planning a trip to Germany soon and was wondering if you could recommend some indie rock music venues in Berlin. By the way, speaking of Germany, I've got a friend Alex from there who I met at a music festival, and we've met up twice already - he's really cool.",
        "I'm more into the lo-fi and garage rock scene. Do you know any good record stores in Berlin where I can find some local bands' music?",
        "I'll definitely check out those record stores and labels. Do you know if there are any local music blogs or zines that I can follow to stay up-to-date with the Berlin music scene?",
        "I'm thinking of checking out some live music venues in Kreuzberg while I'm in Berlin. Do you know of any good ones?",
        "I'm also planning to meet up with my friend Alex from Germany while I'm in Berlin, we've met up twice before and it'll be great to catch up with him again. Do you know any good cafes or bars in Kreuzberg where we could grab a drink and chat?"
      ]
    ]
  },
  {
    "id": "a2f3aa27",
    "kind": "fact",
    "question": "How many followers do I have on Instagram now?",
    "answer": "1300",
    "before": [
      [
        "I'm looking to optimize my Instagram content strategy, can you give me some tips on how to increase engagement and grow my audience?",
        "I've been doing some of these already, like posting regularly and using a consistent aesthetic. It's great to know I'm on the right track. Speaking of which, I'm curious to know if there's a way to see which posts are performing well and which ones aren't. Do you know if Instagram Insights can help me with that? And by the way, I've got 1250 followers on Instagram now, so it'd be great to get some insights on how to optimize my content for them.",
        "What are some tips for creating engaging captions for my posts?",
        "I'm actually thinking of trying out Instagram Live more often. Do you have any tips on how to make my live streams more engaging and interactive?",
        "I'm thinking of doing a Q&A session on my next live stream. Do you have any tips on how to make it more engaging and interactive? For example, how can I encourage viewers to ask questions?"
      ],
      [
        "I'm looking to create a new Instagram post about a recent industry event I attended. Can you help me come up with a catchy caption that will encourage engagement, considering my audience is mostly from the US, UK, and Australia? By the way, I've been meaning to check my current follower count - I think I'm close to 1300 now.",
        "I like the options! For Option 1, can you modify the hashtags to make them more specific to my niche, like #contentcreation or #digitalmarketing, instead of the general #industryevent?",
        "Can you suggest some relevant influencers or content creators in my niche that I could collaborate with, considering my recent growth and engagement on social media?",
        "I think I'll start with micro-influencers and see how it goes. Can you suggest some potential collaboration ideas for me to reach out to them?",
        "I'll reach out to Ashley Gaida and propose a guest blog post collaboration. Here's my message: \"Hi Ashley, I've been following your content on content creation and digital marketing, and I love your insights. I think our audiences would really benefit from a guest post on my blog about creating engaging Instagram content. Would you be interested in writing a post for my audience?\""
      ]
    ]
  },
  {
    "id": "edced276",
    "kind": "fact",
    "question": "How many days did I spend in total traveling in Hawaii and in New York City?",
    "answer": "15 days",
    "before": [
      [
        "I'm thinking of planning another trip soon and I was wondering if you could help me with some budgeting tips. By the way, I recently got back from a solo trip to New York City for five days and I was able to save a lot by staying at a hostel and eating at local cafes.",
        "I'm thinking of going to Europe, probably Paris or Rome, but I'm not sure yet. I've always wanted to visit the Louvre and try some authentic Italian food. Do you think hostels are a good option in Europe as well?",
        "I'm thinking of staying in Europe for around 7-10 days. I've also considered visiting Barcelona or Amsterdam, but I'm not sure yet. I'll have to do some more research and see what each city has to offer. But I definitely want to spend a few days in Paris and try to see the Eiffel Tower and the Louvre. And in Rome, I want to visit the Colosseum and try some authentic Italian food.",
        "I think I'll focus on Paris and Rome for now, and maybe consider adding a third destination later. I've heard that traveling between cities in Europe can be relatively easy and affordable. Is that true?",
        "I'm thinking of spending 4 days in Paris and 3 days in Rome. In Paris, I want to visit the Eiffel Tower, the Louvre, and Montmartre. In Rome, I want to visit the Colosseum, the Vatican City, and explore the Pantheon and Trevi Fountain areas."
      ],
      [
        "I'm trying to plan my next trip and I'm having a hard time deciding whether to go solo or with family. Can you help me weigh the pros and cons of each? By the way, I just got back from an amazing island-hopping trip to Hawaii with my family and it got me thinking about this.",
        "I think flexibility is a big one for me. With my family, we had to plan everything out for the 10-day so far in advance, and it was hard to make changes on the fly. I'm curious, are there any destinations that are particularly well-suited for solo travel?",
        "I've always been fascinated by Japan. I've heard the food is amazing and the culture is so unique. What's the best time to visit Japan, and are there any specific festivals or events I should try to catch?",
        "I'm really interested in the food. I've heard Japanese cuisine is amazing and I'd love to try all the different types of food. Are there any specific dishes or restaurants I should try?"
      ]
    ]
  },
  {
    "id": "2311e44b",
    "kind": "fact",
    "question": "How many pages do I have left to read in 'The Nightingale'?",
    "answer": "190",
    "before": [
      [
        "I'm trying to get back on track with my reading goal, can you help me calculate how many books I need to read per month to reach my goal of 50 books by the end of the year?",
        "I've already read 12 books so far this year, so I'll adjust the calculation accordingly. Also, can you recommend me some non-fiction books that are not too dense and easy to read? I've been enjoying \"Sapiens\" but it's really slow going.",
        "I'd like to explore more non-fiction books like the ones you mentioned. Can you recommend some books in the self-help or personal development category that are actually backed by scientific research, not just inspirational stories or anecdotes? I'm interested in practical advice that can help me improve my daily habits and productivity.",
        "I'm interested in \"Atomic Habits\" and \"Deep Work\". Can you tell me more about how these books can help me with my reading habits, specifically? I'd like to increase my reading speed and retain more information.",
        "I'm currently on page 250 of 'The Nightingale' by Kristin Hannah, and I'm really getting into it. I'd like to apply the principles from 'Atomic Habits' and 'Deep Work' to improve my reading habits. Can you help me create a plan to increase my reading speed and retention? Specifically, I'd like to know how to schedule my reading sessions, eliminate distractions, and practice active reading."
      ],
      [
        "I've been tracking my reading habits and I want to update my spreadsheet. Can you help me calculate how many pages I need to read per day to reach my goal of 50 books by the end of the year, considering I've already read 12 books so far? By the way, I just got back to reading \"The Nightingale\" and I'm excited to finally finish it - it's a long one with 440 pages!",
        "That's a great calculation, thanks. I think my reading speed is a bit slower than that, especially since I've been reading a mix of dense non-fiction and graphic novels. Can you help me adjust the calculation based on my reading speed? For example, I've been reading \"Sapiens\" at a pace of 10-20 pages a week.",
        "I think that's a bit too ambitious for me. Can you help me explore other options, like increasing the number of days I dedicate to reading or finding ways to speed up my reading?",
        "I think I can try to increase the number of days I dedicate to reading. I've been reading graphic novels and manga, which are quicker to get through, so maybe I can alternate between those and my denser non-fiction books. Do you think that's a good idea?"
      ]
    ]
  },
  {
    "id": "3fdac837",
    "kind": "fact",
    "question": "What is the total number of days I spent in Japan and Chicago?",
    "answer": "11 days (or 12 days, if April 15th to 22nd is considered as 8 days)",
    "before": [
      [
        "I'm planning a trip to Chicago and was wondering if you could recommend some good restaurants in the city. I've been to Chicago before and I loved the city.",
        "I'm actually looking for some good Italian restaurants, I had some great Italian food during my last 4-day trip to Chicago.",
        "I think I'll try Carmine's, I've heard good things about it. Do you have any recommendations for hotels near the restaurant?",
        "I think I'll check out The Wit Hotel. I like the sound of the rooftop bar. By the way, I had a great time exploring the city during my last trip in March, especially walking along the Lake Michigan shoreline.",
        "I'll definitely check out Millennium Park and the lakefront path. I actually spent most of my time in the city center during my last trip, so it'll be nice to explore more of the city's outdoor areas. By the way, do you have any recommendations for transportation from the airport to the hotel?\nHere is your response.",
        "I think I'll go with Uber or Lyft, it's usually more convenient for me. By the way, I've been using these services a lot lately, especially during my recent trips."
      ],
      [
        "I'm planning a trip to Asia and I was wondering if you could recommend some must-visit places in Tokyo. I went to Japan before from April 15th to 22nd, and I fell in love with the city.",
        "I'm actually planning to visit other cities in Asia besides Tokyo. Can you recommend some popular destinations in Asia that I can visit within a 5-hour flight radius from Tokyo?",
        "Can you recommend some airlines that operate direct flights from Tokyo to these destinations?",
        "I'm actually loyal to a particular airline, which I've been using for most of my international trips, and I've accumulated enough miles to reach silver status. I was wondering if you could help me find out if this airline operates direct flights from Tokyo to any of these destinations."
      ]
    ]
  },
  {
    "id": "c8c3f81d",
    "kind": "fact",
    "question": "What brand are my favorite running shoes?",
    "answer": "Nike",
    "before": [
      [
        "I'm looking to get some new athletic wear, can you recommend some good brands?",
        "I'm actually looking for something specific, like a new pair of running shoes. Do you know if they have any good deals on running shoes right now?",
        "I'm actually looking for a new pair of Nike running shoes, I've been using them for my daily 5K runs and they've been holding up pretty well. Do you know if they have any new models or sales on Nike shoes?",
        "Nike has been my favourite brand so far for running shoes. I'm looking for a new pair running shoes, specifically the same model as my current ones. Do you know where I can find them or if they have any similar models that might be a good fit?",
        "Wait, I think I remember something. I bought my current shoes at the outlet mall in April, and they were on sale for 20% off. Maybe I can find a similar deal again. Do you think I can find the same model or a similar one at the outlet mall or online?"
      ]
    ]
  },
  {
    "id": "0ddfec37_abs",
    "kind": "not-told",
    "question": "How many autographed football have I added to my collection in the first three months of collection?",
    "answer": "The information provided is not enough. You mentioned collecting autographed baseball but not football.",
    "before": [
      [
        "I'm looking for some information on Mike Trout's latest stats. Can you tell me his current batting average and how many home runs he has this season? By the way, I just got a signed baseball of his last week and it's a great addition to my collection - that's 15 autographed baseballs since I started collecting three months ago!",
        "I'm also interested in error coins. Do you know of any upcoming coin shows in my area?",
        "I've been thinking of expanding my vinyl record collection to include more international pressings. Do you know any good resources for finding rare records from Japan?",
        "I was thinking of attending a stamp show next quarter, do you know if there are any notable stamp shows or exhibitions coming up in the next few months?",
        "I'm actually thinking of selling some of my vintage cameras to make room for new additions to my collection. Do you know of any reputable online marketplaces or forums where I can sell my Leica camera and other vintage cameras?",
        "I'm thinking of listing my Leica camera on Fred Miranda and Rangefinder Forum. Do you think I should include the original lens and accessories to increase the sale value?"
      ],
      [
        "I'm looking to get some information on upcoming sports memorabilia auctions in the city. Do you know of any notable ones happening in the next few weeks? By the way, I just got back from a weekend trip and had some time to organize my collection - I've added 20 autographed baseballs to my collection in the past few months, which is crazy!",
        "I'm also considering selling some of my vinyl records to make space in my collection. Do you know of any good online marketplaces or local record stores that can help me determine their value and potentially sell them?",
        "I'll check out these options and see which one works best for me. By the way, I've been meaning to ask - do you know of any good resources for learning more about error coins? I recently acquired a 1943 Lincoln Wheat Cent with a copper planchet error and I'd love to learn more about it.",
        "I'll definitely check out those resources and see what I can learn about my error coin. By the way, I'm also thinking of getting a new camera lens for my vintage Leica camera. Do you know of any good resources for learning about camera lenses and photography in general?",
        "I'm thinking of selling some of my autographed baseballs to make room for new additions to my collection. Do you know of any good resources for determining their value and potentially selling them?"
      ]
    ]
  },
  {
    "id": "19b5f2b3_abs",
    "kind": "not-told",
    "question": "How long was I in Korea for?",
    "answer": "You did not mention this information. You mentioned staying in Japan, but not in Korea.",
    "before": [
      [
        "I'm planning a trip to Asia and I'm considering visiting Japan. Can you recommend some must-see attractions in Kyoto?",
        "I actually visited Fushimi Inari Shrine when I was in Japan a few months ago. I spent two weeks traveling solo around the country and it was an incredible experience. Can you recommend some good places to stay in Kyoto that are budget-friendly?",
        "I stayed in small hostels and guesthouses during my solo trip to Japan, and it was a great way to meet other travelers. Speaking of which, do you have any recommendations for good onsen (hot springs) in the Kyoto area? I visited one in the mountains during my trip and it was amazing.",
        "I'm actually considering visiting other parts of Asia after Japan. Do you have any recommendations for must-see destinations in Asia?",
        "I'm actually thinking of visiting South Korea. I've heard great things about Seoul and the food there. Do you have any recommendations for must-try dishes or restaurants in Seoul?",
        "I'm thinking of visiting the Demilitarized Zone (DMZ) between North and South Korea. Do you have any recommendations for guided tours or attractions in the area?"
      ]
    ]
  }
];
