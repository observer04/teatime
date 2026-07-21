import { useState, useEffect } from 'react';
import { MessageSquare, Video, Users, Paperclip, Shield, Zap } from 'lucide-react';
import api from '../services/api';

const features = [
  {
    icon: MessageSquare,
    title: 'Instant Messaging',
    description: 'Real-time chat with read receipts, typing indicators, and message search.',
  },
  {
    icon: Video,
    title: 'Video & Voice Calls',
    description: 'Crystal-clear 1:1 and group calls with screen sharing support.',
  },
  {
    icon: Users,
    title: 'Group Chats',
    description: 'Create groups, manage members, and collaborate seamlessly.',
  },
  {
    icon: Paperclip,
    title: 'File Sharing',
    description: 'Share images, documents, and files up to 100MB instantly.',
  },
  {
    icon: Shield,
    title: 'Secure by Default',
    description: 'End-to-end encrypted P2P calls. Your data stays yours.',
  },
  {
    icon: Zap,
    title: 'Lightning Fast',
    description: 'Built with WebSockets for zero-latency real-time updates.',
  },
];

function FloatingParticle({ delay, duration, left, size }) {
  return (
    <div
      className="absolute rounded-full bg-green-500/10 animate-float"
      style={{
        width: size,
        height: size,
        left: `${left}%`,
        bottom: '-20px',
        animationDelay: `${delay}s`,
        animationDuration: `${duration}s`,
      }}
    />
  );
}

export default function LandingPage() {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // Trigger entrance animations
    const timer = setTimeout(() => setMounted(true), 50);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="min-h-screen bg-gray-950 text-white overflow-hidden relative">
      {/* Ambient background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-20%] left-[-10%] w-[500px] h-[500px] bg-green-500/5 rounded-full blur-[120px]" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[400px] h-[400px] bg-emerald-500/5 rounded-full blur-[100px]" />
        <FloatingParticle delay={0} duration={20} left={10} size="6px" />
        <FloatingParticle delay={3} duration={25} left={25} size="4px" />
        <FloatingParticle delay={7} duration={22} left={50} size="8px" />
        <FloatingParticle delay={5} duration={18} left={75} size="5px" />
        <FloatingParticle delay={10} duration={24} left={90} size="7px" />
      </div>

      {/* Nav */}
      <nav className="relative z-10 flex items-center justify-between px-6 py-5 max-w-6xl mx-auto">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-gradient-to-br from-green-400 to-emerald-600 rounded-xl flex items-center justify-center shadow-lg shadow-green-500/20">
            <span className="text-xl">🍵</span>
          </div>
          <span className="text-xl font-bold tracking-tight">TeaTime</span>
        </div>
        <button
          onClick={() => {
            window.location.href = api.getGoogleAuthURL();
          }}
          className="hidden sm:flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/15 border border-white/10 rounded-lg text-sm font-medium transition-all backdrop-blur-sm"
        >
          Sign in with Google
        </button>
      </nav>

      {/* Hero */}
      <section className="relative z-10 max-w-4xl mx-auto px-6 pt-16 pb-20 text-center">
        <div
          className={`transition-all duration-700 ${
            mounted ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
          }`}
        >
          {/* Badge */}
          <div className="inline-flex items-center gap-2 px-4 py-1.5 bg-green-500/10 border border-green-500/20 rounded-full text-green-400 text-sm font-medium mb-8">
            <span className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
            Open Source &amp; Self-Hosted
          </div>

          <h1 className="text-5xl sm:text-6xl lg:text-7xl font-extrabold tracking-tight leading-[1.1] mb-6">
            Chat, Call &amp;{' '}
            <span className="bg-gradient-to-r from-green-400 to-emerald-400 bg-clip-text text-transparent">
              Connect
            </span>
          </h1>

          <p className="text-lg sm:text-xl text-gray-400 max-w-2xl mx-auto mb-10 leading-relaxed">
            A modern messaging app with real-time chat, video calls, and file
            sharing. Simple, fast, and built for the way you communicate.
          </p>

          {/* CTA */}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
            <button
              onClick={() => {
                window.location.href = api.getGoogleAuthURL();
              }}
              className="group flex items-center gap-3 px-7 py-4 bg-gradient-to-r from-green-500 to-emerald-500 hover:from-green-400 hover:to-emerald-400 rounded-xl text-white font-semibold text-lg shadow-xl shadow-green-500/25 transition-all hover:shadow-green-500/40 hover:scale-[1.02] active:scale-[0.98]"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path
                  fill="currentColor"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="currentColor"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="currentColor"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                />
                <path
                  fill="currentColor"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                />
              </svg>
              Get Started with Google
              <span className="transition-transform group-hover:translate-x-0.5">→</span>
            </button>
          </div>
        </div>

        {/* App Preview mockup */}
        <div
          className={`mt-16 transition-all duration-1000 delay-300 ${
            mounted ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-12'
          }`}
        >
          <div className="relative mx-auto max-w-3xl">
            <div className="absolute inset-0 bg-gradient-to-t from-gray-950 via-transparent to-transparent z-10 pointer-events-none" />
            <div className="bg-gray-900/80 border border-gray-800 rounded-2xl p-1 shadow-2xl backdrop-blur-xl">
              {/* Fake title bar */}
              <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-800/50">
                <div className="flex gap-1.5">
                  <div className="w-3 h-3 rounded-full bg-red-500/70" />
                  <div className="w-3 h-3 rounded-full bg-yellow-500/70" />
                  <div className="w-3 h-3 rounded-full bg-green-500/70" />
                </div>
                <div className="flex-1 text-center text-sm text-gray-500 font-medium">
                  TeaTime
                </div>
              </div>
              {/* Fake chat UI */}
              <div className="flex h-[280px] sm:h-[340px]">
                {/* Sidebar */}
                <div className="w-1/3 border-r border-gray-800/50 p-3 space-y-2 hidden sm:block">
                  {['Alice', 'Team Chat', 'Bob', 'Design Group'].map((name, i) => (
                    <div
                      key={name}
                      className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg ${
                        i === 0 ? 'bg-green-500/10 border border-green-500/20' : 'hover:bg-gray-800/50'
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${
                          i === 0
                            ? 'bg-green-500/20 text-green-400'
                            : 'bg-gray-700 text-gray-400'
                        }`}
                      >
                        {name[0]}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-gray-300 truncate">{name}</div>
                        <div className="text-xs text-gray-600 truncate">
                          {i === 0 ? 'Hey! Video call?' : i === 1 ? '3 new messages' : 'Seen'}
                        </div>
                      </div>
                      {i === 0 && (
                        <div className="w-2 h-2 bg-green-400 rounded-full" />
                      )}
                    </div>
                  ))}
                </div>
                {/* Messages area */}
                <div className="flex-1 flex flex-col p-4">
                  <div className="flex-1 space-y-3">
                    <div className="flex gap-2">
                      <div className="w-7 h-7 rounded-full bg-purple-500/20 text-purple-400 flex items-center justify-center text-xs font-bold shrink-0">
                        A
                      </div>
                      <div className="bg-gray-800 rounded-2xl rounded-tl-md px-4 py-2 text-sm text-gray-300 max-w-[75%]">
                        Hey! Want to hop on a video call? 📹
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <div className="bg-green-600 rounded-2xl rounded-tr-md px-4 py-2 text-sm text-white max-w-[75%]">
                        Sure! Give me 2 minutes 🍵
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <div className="w-7 h-7 rounded-full bg-purple-500/20 text-purple-400 flex items-center justify-center text-xs font-bold shrink-0">
                        A
                      </div>
                      <div className="bg-gray-800 rounded-2xl rounded-tl-md px-4 py-2 text-sm text-gray-300 max-w-[75%]">
                        Take your time! I&apos;ll share the design files too
                      </div>
                    </div>
                  </div>
                  {/* Fake input */}
                  <div className="mt-3 flex items-center gap-2 bg-gray-800/50 rounded-xl px-4 py-2.5 border border-gray-700/50">
                    <Paperclip className="w-4 h-4 text-gray-500" />
                    <span className="text-sm text-gray-500 flex-1">Type a message...</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Features */}
      <section className="relative z-10 max-w-6xl mx-auto px-6 pb-24">
        <div
          className={`text-center mb-14 transition-all duration-700 delay-500 ${
            mounted ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
          }`}
        >
          <h2 className="text-3xl sm:text-4xl font-bold mb-4">
            Everything you need to{' '}
            <span className="text-green-400">stay connected</span>
          </h2>
          <p className="text-gray-400 text-lg max-w-xl mx-auto">
            Built for speed and simplicity. No bloat, no ads, no tracking.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {features.map((feature, i) => (
            <div
              key={feature.title}
              className={`group p-6 bg-gray-900/50 border border-gray-800/50 rounded-2xl hover:border-green-500/30 hover:bg-gray-900/80 transition-all duration-300 backdrop-blur-sm ${
                mounted ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
              }`}
              style={{ transitionDelay: `${600 + i * 100}ms` }}
            >
              <div className="w-11 h-11 bg-green-500/10 border border-green-500/20 rounded-xl flex items-center justify-center mb-4 group-hover:bg-green-500/15 transition-colors">
                <feature.icon className="w-5 h-5 text-green-400" />
              </div>
              <h3 className="text-lg font-semibold mb-2 text-gray-100">{feature.title}</h3>
              <p className="text-gray-500 text-sm leading-relaxed">{feature.description}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Footer */}
      <footer className="relative z-10 border-t border-gray-800/50 py-8">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-gray-500 text-sm">
            <span>🍵</span>
            <span>TeaTime — Open source chat</span>
          </div>
          <div className="text-gray-600 text-sm">
            Built with React, Go &amp; WebRTC
          </div>
        </div>
      </footer>

      <style>{`
        @keyframes float {
          0%, 100% { transform: translateY(0) scale(1); opacity: 0; }
          10% { opacity: 1; }
          90% { opacity: 1; }
          100% { transform: translateY(-100vh) scale(1.5); opacity: 0; }
        }
        .animate-float {
          animation: float linear infinite;
        }
      `}</style>
    </div>
  );
}
