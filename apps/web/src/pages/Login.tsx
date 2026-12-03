import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';
import { BrandMark } from '../components/ChannelIcon';
import { Button } from '../components/ui';

export default function Login() {
  const { authed, ready, setupRequired, login, setupOwner } = useAuth();
  const navigate = useNavigate();

  const [businessName, setBusinessName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (ready && authed) {
    return <Navigate to="/inbox" replace />;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (setupRequired && passphrase.length < 10) {
      setError('Please choose a passphrase with at least 10 characters.');
      return;
    }
    if (!passphrase) {
      setError('Please enter your passphrase.');
      return;
    }

    setSubmitting(true);
    try {
      if (setupRequired) {
        await setupOwner({
          business_name: businessName.trim() || undefined,
          name: name.trim() || undefined,
          email: email.trim() || undefined,
          passphrase
        });
      } else {
        await login({
          email: email.trim() || undefined,
          passphrase
        });
      }
      navigate('/inbox', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not connect right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-evergreen-bg text-evergreen-text flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-evergreen-card border border-evergreen-border rounded-card shadow-mist-md p-6 sm:p-8">
        <div className="flex flex-col items-center text-center mb-6">
          <BrandMark className="w-12 h-12 mb-3" />
          <h1 className="text-2xl font-bold tracking-tight">
            {setupRequired ? 'Create your OmniFlow workspace' : 'Sign in to OmniFlow'}
          </h1>
          <p className="text-sm text-evergreen-text-muted mt-1">
            {setupRequired
              ? 'Set up the owner account once. You can invite front-desk staff later.'
              : 'Calm, unified inbox for your customer messages.'}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 px-4 py-3 rounded-card bg-evergreen-danger-bg text-evergreen-danger border border-evergreen-danger/30 text-sm font-medium"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {setupRequired && (
            <>
              <div>
                <label htmlFor="setup-business" className="block text-sm font-semibold mb-1.5">
                  Business name <span className="text-evergreen-text-muted font-normal">(optional)</span>
                </label>
                <input
                  id="setup-business"
                  type="text"
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  placeholder="e.g. Evergreen Dental Clinic"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-card bg-evergreen-card border-[1.5px] border-evergreen-border text-evergreen-text placeholder:text-evergreen-text-muted/70"
                />
              </div>

              <div>
                <label htmlFor="setup-name" className="block text-sm font-semibold mb-1.5">
                  Your name <span className="text-evergreen-text-muted font-normal">(optional)</span>
                </label>
                <input
                  id="setup-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Priya"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-card bg-evergreen-card border-[1.5px] border-evergreen-border text-evergreen-text placeholder:text-evergreen-text-muted/70"
                />
              </div>
            </>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-sm font-semibold mb-1.5">
              Email{' '}
              <span className="text-evergreen-text-muted font-normal">
                {setupRequired ? '(optional)' : '(required for staff, optional for owner)'}
              </span>
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@yourbusiness.com"
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-card bg-evergreen-card border-[1.5px] border-evergreen-border text-evergreen-text placeholder:text-evergreen-text-muted/70"
            />
          </div>

          <div>
            <label htmlFor="auth-passphrase" className="block text-sm font-semibold mb-1.5">
              Passphrase
            </label>
            <div className="relative">
              <input
                id="auth-passphrase"
                type={showPass ? 'text' : 'password'}
                autoComplete={setupRequired ? 'new-password' : 'current-password'}
                required
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder={setupRequired ? 'At least 10 characters' : 'Enter your passphrase'}
                className="w-full min-h-[44px] pl-3.5 pr-12 py-2.5 rounded-card bg-evergreen-card border-[1.5px] border-evergreen-border text-evergreen-text placeholder:text-evergreen-text-muted/70"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label={showPass ? 'Hide passphrase' : 'Show passphrase'}
                className="absolute right-0.5 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-evergreen-text-muted hover:text-evergreen-text"
              >
                {showPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
            {setupRequired && (
              <p className="text-xs text-evergreen-text-muted mt-1.5">
                Use 10 or more characters you can easily remember (e.g. three everyday words).
              </p>
            )}
          </div>

          <Button type="submit" loading={submitting} className="w-full">
            {setupRequired ? (
              <>
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                Create owner account
              </>
            ) : (
              <>
                <Lock className="w-4 h-4" aria-hidden="true" />
                Sign in
              </>
            )}
          </Button>
        </form>
      </div>
    </div>
  );
}
