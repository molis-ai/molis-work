/**
 * Questions of LoCoMo (https://github.com/snap-research/locomo, `data/locomo10.json`), word for word. In LoCoMo two people chat; here the person is
 * the one the question is about, and `before` is what that one of the two said, in the conversations the benchmark names as its evidence. What the
 * other said is left out, since somebody else's words are not the person's. Which ones: by the benchmark's own types four of a single conversation,
 * three over several, two that take a conclusion and three of what the person never said (the other did). Of each those with the fewest messages, then
 * the fewest characters, one for each person, so that nobody chose them by how the Assistant does. Left out: whatever rests on a photo, and every
 * question about time or naming a day, since these conversations are all had today.
 *
 * NOT FOR COMMERCIAL USE. Creative Commons Attribution-NonCommercial 4.0 International, see ../../THIRD-PARTY.md. This file and locomo.ts go before
 * the product is sold (BL-locomo-non-commercial).
 */
export interface LoCoMoQuestion {
  readonly id: string;
  /** `fact`: something they told, or what follows from it. `all`: several things, told at different times, every one of them asked for. `not-told`: they never said it, and `answer` is what the other of the two said of themselves. */
  readonly kind: "fact" | "all" | "not-told";
  /** Who the person is in LoCoMo: its questions call them by name. */
  readonly who: string;
  readonly question: string;
  readonly answer: string;
  readonly before: readonly (readonly string[])[];
}
export const LOCOMO: readonly LoCoMoQuestion[] = [
  {
    "id": "50-108",
    "kind": "fact",
    "who": "Dave",
    "question": "What emotion does Dave mention feeling when he sees the relief of someone whose car he fixed?",
    "answer": "Proud",
    "before": [
      [
        "Hey Calvin! Been a while, what's up? I'm tied up with car stuff lately, yesterday I came back from San Francsico with some great insights and knowledge on car modification that I want to share with you! Changing things around, and giving an old car a new life - so satisfying!",
        "Yeah, it's great fixing stuff up and seeing it turn out better. It's really rewarding and gives me a sense of purpose. Plus, it feels like I'm making a difference when I fix someone's car.",
        "Yeah, it's great! It feels really good to make a difference and see their relief when their car is fixed. Makes me proud!",
        "Cool! Let me know when you're free and we can catch up in Boston.",
        "Looking forward to seeing you! Have a safe trip, see ya!"
      ]
    ]
  },
  {
    "id": "44-74",
    "kind": "fact",
    "who": "Andrew",
    "question": "What challenge is Andrew facing in their search for a pet?",
    "answer": "Finding a pet-friendly spot in the city",
    "before": [
      [
        "That sounds amazing! Must have been so happy watching them running around. It's moments like that which show us how amazing animals are. Glad you had a great time. By the way, I think you mentioned before that you've taken them on a hiking trip? ",
        "That sounds amazing! I'm sure it was a memorable experience. Did you manage to capture it? I'd love to see a photo!",
        "Wow, incredible sunset and the scenery! Must have been magical. Thanks for sharing!",
        "I'm still on the hunt, but it's tough finding a pet-friendly spot in the city. Been checking out some places, but no luck so far. A bit discouraged but I'm determined to find the right place and dog.",
        "Thanks! I won't give up. ",
        "Thanks! Your assistance is greatly appreciated. So thankful for your help."
      ]
    ]
  },
  {
    "id": "42-110",
    "kind": "fact",
    "who": "Joanna",
    "question": "What was Joanna's audition for?",
    "answer": "writing gig",
    "before": [
      [
        "Hey Nate! Been quite a ride - in a good way - had an audition yesterday for a writing gig.",
        "Thanks, Nate! It went alright. Mixed emotions - definitely excited but also a bit anxious. Keep those fingers crossed!",
        "Thanks, Nate! Your support means a lot. I'll make sure to keep you updated. Anything new on your end?",
        "Best of luck in the tournament! It sounds like it would be difficult to go through so many days of intense gaming! This is my go-to place for writing inspiration. It helps me stay sharp and motivated.",
        "Definitely! Read lots and try out different genres. Build a solid understanding of literature. Don't be afraid to write and share, even if it's just with friends. Practicing and gathering feedback will make you better. Have faith in yourself and continue following your writing dreams - it's tough but worth it.",
        "Thanks Nate! Appreciate your kind words and support. Let's keep going for our dreams and work hard. Catch you later!"
      ]
    ]
  },
  {
    "id": "42-111",
    "kind": "fact",
    "who": "Nate",
    "question": "Why did Nate choose the hair color he did?",
    "answer": "Bright and bold - like him",
    "before": [
      [
        "Hey Jo, guess what I did? Dyed my hair last week - come see!",
        "I'm so stoked about it! Check it out!",
        "Thanks Jo! I picked this color because it's bright and bold - like me! I wanted to stand out from the regular options.",
        "Wow, that sunset looks awesome! Jealous! I bet you had a great time. Are there any more exciting trips coming up for you?",
        "I understand, Joanna. Big projects can be so taxing. Keep me posted on how it goes, alright?",
        "Sounds great, See you soon?",
        "Take care!"
      ]
    ]
  },
  {
    "id": "50-33",
    "kind": "fact",
    "who": "Dave",
    "question": "Where did Dave return from with new knowledge of different techniques of car restoration?",
    "answer": "San Francisco",
    "before": [
      [
        "Hey Cal, how's it going? Something cool happened since last we talked - I got to go to a car workshop in San Francisco! So cool to dive into the world of car restoration and see all the different techniques. People were really passionate and dedicated - truly inspiring!",
        "It's always great to learn and grow. So, what have you been up to lately?",
        "Wow, Calvin! I bet playing for an eager audience was an incredible experience. Exploring Japan must have been amazing! How did Tokyo react to your music? Did you have any special moments there?",
        "Wow, Calvin, sounds amazing! Got any pictures from that show? Would love to see the atmosphere.",
        "The energy in that pic is awesome! Seeing everyone with their hands up must have been really cool. It's great when your passion brings joy to others!",
        "Yeah, the project is going great! Here's a pic of the car I'm restoring. It's pretty cool seeing it go from a beat-up mess to a real beauty.",
        "Thanks, Calvin! Fingers crossed it'll be all fixed up by the end of next month. Lots of elbow grease but it'll be worth the transformation.",
        "Thanks, Cal! Your support means a lot to me."
      ],
      [
        "Hey Calvin! Been a while, what's up? I'm tied up with car stuff lately, yesterday I came back from San Francsico with some great insights and knowledge on car modification that I want to share with you! Changing things around, and giving an old car a new life - so satisfying!",
        "Yeah, it's great fixing stuff up and seeing it turn out better. It's really rewarding and gives me a sense of purpose. Plus, it feels like I'm making a difference when I fix someone's car.",
        "Yeah, it's great! It feels really good to make a difference and see their relief when their car is fixed. Makes me proud!",
        "Cool! Let me know when you're free and we can catch up in Boston.",
        "Looking forward to seeing you! Have a safe trip, see ya!"
      ]
    ]
  },
  {
    "id": "47-23",
    "kind": "all",
    "who": "John",
    "question": "Who or which organizations have been the beneficiaries of John's charity tournaments?",
    "answer": "animal shelter, homeless, children's hospital",
    "before": [
      [
        "Hey James! No worries, I know you are really busy at work. I'm good, thanks for asking. Oh, I've been organizing something with my friends yesterday - it was cool! Guess what it was, I'll give you a little hint.",
        "Nope, not a new game. We put together a tournament for our favorite game, CS:GO. Lots showed up and we made a bunch of money for charity!",
        "Definitely worth it! It took some planning and coordination, but seeing everyone come together for a good cause was so rewarding.",
        "Yeah, for sure! It was awesome and I want to do more events like that. It combines my interests and helps the community. Plus, it's great to get people together for some friendly competition.",
        "Our main goal was to raise money for a dog shelter, which is not far from the street where I live. And we did it!",
        "I agree. We still had some money left after helping the shelter, and we decided to use this money to buy groceries and cook some food for the homeless. They were very happy about it.",
        "Thanks for your support, James! I won't stop there, I will do more and more good things!"
      ],
      [
        "Hey James! Hope you're doing great. I've some amazing news - I held a gaming tourney with my buddies last night. We played Fortnite and a few other games. We raised a decent amount for a children's hospital. Combining gaming and a good cause felt awesome!",
        "Thanks! We all pulled together for a great cause. My gaming pals and I also played Overwatch and Apex Legends. Everyone had a blast raising money for the kids' hospital. The atmosphere was awesome and everyone was so competitive. In the end, we raised a good amount. Feels good to use our love of gaming for good!",
        "I got a great shot at the tournament. Check it out! Everyone was so hyped, and it felt great knowing we were playing for a good cause.",
        "Thanks! I'm glad you enjoyed it. It was a really awesome moment - unforgettable for all of us! What's new with you?",
        "Wow, that's a really big decision! I hope you both have weighed the pros and cons. Where are you going to live?",
        "You love spending time together in this bar, don't you?",
        "Awesome, James! Excited to hear how it goes. Keep me posted and good luck!",
        "No worries! I'm here for you whenever you need. Stay safe and chat soon!"
      ]
    ]
  },
  {
    "id": "26-20",
    "kind": "all",
    "who": "Melanie",
    "question": "What do Melanie's kids like?",
    "answer": "dinosaurs, nature",
    "before": [
      [
        "Hey, Caroline! Nice to hear from you! Love the necklace, any special meaning to it?",
        "That's gorgeous, Caroline! It's awesome what items can mean so much to us, right? Got any other objects that you treasure, like that necklace?",
        "That sounds great, Caroline! It's awesome having stuff around that make us think of good connections and times. Actually, I just took my fam camping in the mountains last week - it was a really nice time together!",
        "It was an awesome time, Caroline! We explored nature, roasted marshmallows around the campfire and even went on a hike. The view from the top was amazing! The 2 younger kids love nature. It was so special having these moments together as a family - I'll never forget it!",
        "Thanks, Caroline! Family time matters to me. What's up with you lately?",
        "Sounds great! What kind of counseling and mental health services do you want to persue?",
        "Woah, Caroline, it sounds like you're doing some impressive work. It's inspiring to see your dedication to helping others. What motivated you to pursue counseling?",
        "Wow, Caroline! You've gained so much from your own experience. Your passion and hard work to help others is awesome. Keep it up, you're making a big impact!",
        "Congrats Caroline! Good on you for going after what you really care about."
      ],
      [
        "Hey Caroline! Missed you. Anything new? Spill the beans!",
        "That's awesome, Caroline! Congrats on following your dreams. Yesterday I took the kids to the museum - it was so cool spending time with them and seeing their eyes light up!",
        "They were stoked for the dinosaur exhibit! They love learning about animals and the bones were so cool. It reminds me why I love being a mom.",
        "Sounds great! What kind of books you got in your library?",
        "I loved reading \"Charlotte's Web\" as a kid. It was so cool seeing how friendship and compassion can make a difference.",
        "That's a gorgeous photo, Caroline! Wow, the love around you is awesome. How have your friends and fam been helping you out with your transition?",
        "Wow, Caroline! It's great you have people to support you, that's really awesome!",
        "Glad you have support, Caroline! Unconditional love is so important. Here's a pic of my family camping at the beach. We love it, it brings us closer!"
      ]
    ]
  },
  {
    "id": "43-28",
    "kind": "fact",
    "who": "Tim",
    "question": "Which popular time management technique does Tim use to prepare for exams?",
    "answer": "Pomodoro technique",
    "before": [
      [
        "Hey John! Hope you're doing good. Guess what? I went to a castle during my trip to the UK last Friday and it was unbelievable! The architecture and the history were amazing!",
        "Ouch, bummer about the injury. Hang tight. This week has been swamped with exams for me but I'm plowing through.",
        "Exams can be challenging, but I'm putting in my best effort. Feeling optimistic and working diligently! How do you stay motivated during difficult study sessions?",
        "That's cool! I like breaking up my studying into smaller parts. 25 minutes on, then 5 minutes off for something fun. It's less overwhelming and keeps me on track.",
        "Thanks! Appreciate your support. I hope your injury heals soon.",
        "That's good to hear, I'm glad.",
        "I bet. It's like if I couldn't read due to an injury.",
        "Take care! Keep pushing on. Talk soon."
      ]
    ]
  },
  {
    "id": "26-23",
    "kind": "fact",
    "who": "Caroline",
    "question": "Would Caroline likely have Dr. Seuss books on her bookshelf?",
    "answer": "Yes, since she collects classic children's books",
    "before": [
      [
        "Hey Mel! Long time no talk. Lots has been going on since then!",
        "Since our last chat, I've been looking into counseling or mental health work more. I'm passionate about helping people and making a positive impact. It's tough, but really rewarding too. Anything new happening with you?",
        "Melanie, that's a great pic! That must have been awesome. What were they so stoked about?",
        "Being a mom is awesome. I'm creating a library for when I have kids. I'm really looking forward to reading to them and opening up their minds.",
        "I've got lots of kids' books- classics, stories from different cultures, educational books, all of that. What's a favorite book you remember from your childhood?",
        "Wow, that's great! It sure shows how important friendship and compassion are. It's made me appreciate how lucky I am to have my friends and family helping with my transition. They make all the difference. We even had a picnic last week!",
        "Thanks, Melanie! This support network has been amazing. They've been there for me every step of the way giving me love, guidance, and acceptance. I couldn't have done it without them.",
        "I'm so lucky to have such a great support system around me. Their love and encouragement has really helped me accept and grow into my true self. They've been instrumental in my transition."
      ]
    ]
  },
  {
    "id": "50-179",
    "kind": "not-told",
    "who": "Calvin",
    "question": "What emotion does Calvin mention feeling when he sees the relief of someone whose car he fixed?",
    "answer": "Proud",
    "before": [
      [
        "Hey Dave! Nice to hear from you. That's cool! I totally understand the satisfaction you get from fixing cars. It's like you're giving them new life.",
        "Wow, you must feel great making a real difference in someone's life, like being their superhero!",
        "Wow, Dave, that's awesome! You should be really proud of yourself for bringing joy to others. I booked a flight ticket to Boston last week! I'm so excited about my upcoming trip to Boston. Look at this! See you soon, buddy!",
        "Yeah, for sure! I'll let you know when I'm in Boston. See you soon!",
        "Thanks, Dave! Gotta stay safe on the trip. Can't wait to see you there! I will contact you when I arrive. Goodbye!"
      ]
    ]
  },
  {
    "id": "42-213",
    "kind": "not-told",
    "who": "Joanna",
    "question": "Why did Joanna choose the hair color she did?",
    "answer": "Bright and bold - like her",
    "before": [
      [
        "Wow, Nate! Can't wait to see it. Must feel so liberating! How're you feeling?",
        "Wow, your new hair color looks amazing! What made you choose that shade? Tell me all about it!",
        "That's amazing, Nate! Your boldness really inspired me. It reminded me of this gorgeous sunset I saw while hiking the other day. It made me realize the importance of showing the world who we are.",
        "I did! the sky was so gorgeous! Wish I had a vacation lined up, but right now my writing is consuming me. Hoping for some good news soon!",
        "Cheers, Nate! Your support means a lot. I'll definitely keep you updated.",
        "Totally! Bye Nate!"
      ]
    ]
  },
  {
    "id": "50-181",
    "kind": "not-told",
    "who": "Dave",
    "question": "Which horror movie did Dave mention as one of his favorites?",
    "answer": "Ratatouille",
    "before": [
      [
        "Hey Calvin! Long time no talk! Got some cool news to share - last night was a blast! My band and I were jamming and the music just kept flowing. We had so much fun rehearsing! Also, last weekend, I had the opportunity to attend a rock concert here in Boston. Just take a look at what an amazing atmosphere it was!",
        "Hey Calvin! I wish we had recorded the jam, but we were way too into it and totally forgot.",
        "Wow, that's a gorgeous poster! It reminds me of one of my favorite Disney movies. I love the lesson it teaches about following your dreams no matter what others say. Have you seen it yet?",
        "Thanks, Calvin! It's been awesome. Been restoring this vintage beauty - here is the final result pic, take a look!",
        "Thanks, Calvin! It's so satisfying to see this brought back to life, especially with people's reactions when they see the finished product - makes all the hard work worth it.",
        "Thanks, Calvin! It means a lot that you appreciate what I do. I'm glad that I can make people happy and that's what I'm gonna keep doing. Got to go now, I have a lot of work to do! Take care!"
      ]
    ]
  }
];
